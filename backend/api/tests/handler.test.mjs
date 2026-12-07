import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { createHandler } from '../src/handler.mjs';

const program = Keypair.generate().publicKey;
const market = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const payer = Keypair.generate();
const phoenix = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const env = {
  EXIT_ODDS_CHAIN: 'devnet', EXIT_ODDS_PROGRAM: program.toBase58(), EXIT_ODDS_SOL_MARKET: market.toBase58(),
  EXIT_ODDS_USDC_MINT: mint.toBase58(), EXIT_ODDS_RPC_SECRET_ID: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:rpc',
};

function service({ genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1', venue = true, chain = 'devnet', pilot } = {}) {
  const calls = [];
  const request = async (url, options) => {
    assert.equal(url, 'https://provider.example/private');
    const rpc = JSON.parse(options.body);
    calls.push(rpc);
    const result = rpc.method === 'getGenesisHash' ? genesis
      : rpc.method === 'getMultipleAccounts' && rpc.params[0].length === 5 ? { value: [
        { executable: true }, venue ? { executable: true } : null, { owner: phoenix }, { owner: phoenix }, { owner: token },
      ] } : 'forwarded';
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }));
  };
  const secretClient = { async send(command) {
    assert.equal(command.input.SecretId, env.EXIT_ODDS_RPC_SECRET_ID);
    return { SecretString: '{"url":"https://provider.example/private"}' };
  } };
  const handler = createHandler({ env: { ...env, EXIT_ODDS_CHAIN: chain }, request, secretClient, pilot });
  const get = rawPath => handler({ rawPath, requestContext: { http: { method: 'GET' } } });
  const rpc = (method, params) => handler({
    rawPath: '/v1/rpc', requestContext: { http: { method: 'POST' } },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'request-1', method, params }),
  }).then(response => JSON.parse(response.body));
  return { get, rpc, calls };
}

test('checks executable accounts and returns only public configuration', async () => {
  const api = service();
  const health = await api.get('/healthz');
  assert.equal(health.statusCode, 200);
  assert.equal(api.calls.length, 0);
  const response = await api.get('/v1/config');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), { chain: 'devnet', program: program.toBase58(), market: market.toBase58(), mint: mint.toBase58(), phoenix: 'production' });
  assert.equal((await api.get('/v1/config')).statusCode, 200);
  assert.equal(api.calls.length, 2);
});

test('exposes self-service orders only when enabled on the isolated network', async () => {
  const method = 'exitOddsRequestQuotes';
  const pilot = {
    supports: input => input === method,
    async run(input, params) { return { input, params }; },
  };
  const args = [payer.publicKey.toBase58(), '59880000', 123, 'signed'];
  for (const disabled of [service({ pilot }), service({ chain: 'localnet' })]) {
    assert.equal((await disabled.rpc(method, args)).error.code, -32602);
    assert.equal(JSON.parse((await disabled.get('/v1/config')).body).testPilot, undefined);
  }
  const enabled = service({ chain: 'localnet', pilot });
  assert.equal(JSON.parse((await enabled.get('/v1/config')).body).testPilot, true);
  assert.deepEqual((await enabled.rpc(method, args)).result, { input: method, params: args });
  assert.equal((await enabled.rpc(method, [...args, 'extra'])).error.code, -32602);
});

test('fails readiness when the Phoenix executable is absent or the cluster is wrong', async () => {
  assert.equal((await service({ venue: false }).get('/v1/config')).statusCode, 503);
  assert.equal((await service({ genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2dCs' }).get('/v1/config')).statusCode, 503);
});

test('allows only account scans scoped to the wallet and Exit Odds offer layout', async () => {
  const api = service();
  assert.equal((await api.rpc('getProgramAccounts', [program.toBase58(), { filters: [{ dataSize: 306 }] }])).error.code, -32602);
  assert.equal((await api.rpc('getProgramAccounts', [program.toBase58(), { filters: 'invalid' }])).error.code, -32602);
  assert.equal(api.calls.length, 0);
  const filter = { filters: [{ dataSize: 306 }, { memcmp: { offset: 97, bytes: payer.publicKey.toBase58() } }] };
  assert.equal((await api.rpc('getProgramAccounts', [program.toBase58(), filter])).result, 'forwarded');
  assert.equal((await api.rpc('getProgramAccounts', [phoenix, filter])).error.code, -32602);
  assert.equal(api.calls.length, 3);
});

test('relays a signed Exit Odds packet and rejects unsigned or unrelated transfers', async () => {
  const api = service();
  const make = () => new Transaction({ feePayer: payer.publicKey, blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 12 });
  const exit = new TransactionInstruction({
    programId: program, keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }], data: Buffer.from([2, 1]),
  });
  const unsigned = make().add(exit).serialize({ requireAllSignatures: false });
  const unrelated = make().add(exit, SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: market, lamports: 1 }));
  unrelated.sign(payer);
  for (const bytes of [unsigned, unrelated.serialize()]) {
    assert.equal((await api.rpc('sendTransaction', [bytes.toString('base64')])).error.code, -32602);
  }
  assert.equal(api.calls.length, 0);
  const proper = make().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), exit);
  proper.sign(payer);
  assert.equal((await api.rpc('sendTransaction', [proper.serialize().toString('base64'), { skipPreflight: true, maxRetries: 80 }])).result, 'forwarded');
  assert.deepEqual(api.calls.at(-1).params[1], { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2 });
});
