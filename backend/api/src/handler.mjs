import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { createPublicKey, verify } from 'node:crypto';
import { depthAtFloor, readDepth } from './orderbook.mjs';
import { PilotError } from './pilot.mjs';
import {
  getAddressEncoder, getCompiledTransactionMessageDecoder, getTransactionDecoder,
  getTransactionEncoder, isAddress,
} from '@solana/kit';

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ASSOCIATED_TOKEN = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const COMPUTE = 'ComputeBudget111111111111111111111111111111';
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const MAX_BODY = 16_384;
const MAX_RESPONSE = 16 * 1024 * 1024;
const OFFER_BYTES = 306;
const GENESIS_PREFIX = { devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1', testnet: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z' };
const PHOENIX = {
  production: { program: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', config: '2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ' },
  beta: { program: 'phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf', config: '3CkM38UaZW6nyTJku4ABE5jjS5AComQErrkd55LGTfxa' },
};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const publicKey = value => typeof value === 'string' && value.length <= 44 && isAddress(value);
const signature = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);

function publicConfig(env) {
  const { EXIT_ODDS_CHAIN: chain, EXIT_ODDS_PROGRAM: program, EXIT_ODDS_SOL_MARKET: market, EXIT_ODDS_USDC_MINT: mint } = env;
  const phoenix = env.EXIT_ODDS_PHOENIX ?? 'production';
  if (!(Object.hasOwn(GENESIS_PREFIX, chain) || chain === 'localnet') || ![program, market, mint].every(publicKey) || !Object.hasOwn(PHOENIX, phoenix)) {
    throw new Error('Release configuration is incomplete');
  }
  return { chain, program, market, mint, phoenix };
}

function isSignedExitTransaction(encoded, program) {
  if (typeof encoded !== 'string' || encoded.length > 1644 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  try {
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > 1232 || bytes.toString('base64') !== encoded) return false;
    const transaction = getTransactionDecoder().decode(bytes);
    if (!Buffer.from(getTransactionEncoder().encode(transaction)).equals(bytes)) return false;
    const message = getCompiledTransactionMessageDecoder().decode(transaction.messageBytes);
    if (message.version !== 'legacy' || message.header.numSignerAccounts === 0) return false;
    const programFor = instruction => message.staticAccounts[instruction.programAddressIndex];
    const exit = message.instructions.filter(ix => programFor(ix) === program);
    if (exit.length !== 1 || !exit[0].data) return false;
    const tag = exit[0].data[0];
    if (exit[0].data.length !== [193, 2, 2, 1][tag]) return false;
    const permitted = new Set([program, COMPUTE, ...(tag === 0 ? [ASSOCIATED_TOKEN] : [])]);
    if (!message.instructions.every(ix => permitted.has(programFor(ix)))) return false;

    const signers = message.staticAccounts.slice(0, message.header.numSignerAccounts);
    return signers.every(address => {
      const signature = transaction.signatures[address];
      if (!signature) return false;
      const key = createPublicKey({
        key: Buffer.concat([ED25519_SPKI, Buffer.from(getAddressEncoder().encode(address))]),
        type: 'spki',
        format: 'der',
      });
      return verify(null, transaction.messageBytes, key, signature);
    });
  } catch {
    return false;
  }
}

function normalizeRpc(input, config) {
  if (!object(input) || input.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof input.id)
      || String(input.id).length > 100 || !Array.isArray(input.params ?? [])) return null;
  const params = input.params ?? [];
  let normalized;
  switch (input.method) {
    case 'exitOddsOrderBook':
      if (params.length === 1 && typeof params[0] === 'string' && /^[1-9]\d{0,15}$/.test(params[0])) normalized = params;
      break;
    case 'getAccountInfo':
      if (publicKey(params[0]) && params.length <= 2) normalized = [params[0], { encoding: 'base64', commitment: 'confirmed' }];
      break;
    case 'getMultipleAccounts':
      if (Array.isArray(params[0]) && params[0].length > 0 && params[0].length <= 32 && params[0].every(publicKey) && params.length <= 2) {
        const length = params[1]?.dataSlice?.length;
        const dataSlice = params[1]?.dataSlice?.offset === 0 && Number.isInteger(length) && length >= 0 && length <= 8192
          ? { offset: 0, length } : undefined;
        normalized = [params[0], { encoding: 'base64', commitment: 'confirmed', ...(dataSlice && { dataSlice }) }];
      }
      break;
    case 'getProgramAccounts': {
      const filters = params[1]?.filters;
      if (!Array.isArray(filters)) break;
      const size = filters.find(filter => filter?.dataSize === OFFER_BYTES);
      const owner = filters.find(filter => [1, 97].includes(filter?.memcmp?.offset));
      if (params.length === 2 && params[0] === config.program && filters.length === 2 && size && publicKey(owner?.memcmp?.bytes)) {
        normalized = [config.program, { commitment: 'confirmed', encoding: 'base64', filters: [
          { dataSize: OFFER_BYTES }, { memcmp: { offset: owner.memcmp.offset, bytes: owner.memcmp.bytes } },
        ] }];
      }
      break;
    }
    case 'getLatestBlockhash':
    case 'getBlockHeight':
    case 'getSlot':
      if (params.length <= 1) normalized = [{ commitment: 'confirmed' }];
      break;
    case 'getSignatureStatuses':
      if (Array.isArray(params[0]) && params[0].length > 0 && params[0].length <= 16 && params[0].every(signature) && params.length <= 2) {
        normalized = [params[0], { searchTransactionHistory: true }];
      }
      break;
    case 'getSignaturesForAddress':
      if (publicKey(params[0]) && params.length <= 2) {
        const limit = Number(params[1]?.limit);
        normalized = [params[0], { commitment: 'confirmed', limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 12) : 12 }];
      }
      break;
    case 'getTransaction':
      if (signature(params[0]) && params.length <= 2) {
        normalized = [params[0], { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 0 }];
      }
      break;
    case 'sendTransaction':
      if (params.length <= 2 && isSignedExitTransaction(params[0], config.program)) {
        normalized = [params[0], { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2 }];
      }
      break;
  }
  return normalized && { jsonrpc: '2.0', id: input.id, method: input.method, params: normalized };
}

const json = (statusCode, value, maxAge = 0) => ({
  statusCode,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
    'x-content-type-options': 'nosniff',
  },
  body: JSON.stringify(value),
});

async function boundedJson(response) {
  if (!response.ok || !response.body) throw new Error('RPC rejected request');
  const reader = response.body.getReader();
  const chunks = [];
  let byteCount = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    byteCount += value.length;
    if (byteCount > MAX_RESPONSE) {
      await reader.cancel();
      throw new Error('RPC response exceeds the service limit');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createHandler({ env = process.env, request = fetch, secretClient, pilot } = {}) {
  let upstream;
  let upstreamUntil = 0;
  let verifiedUntil = 0;
  let verifying;
  let book;
  async function rpcUrl() {
    if (upstream && Date.now() < upstreamUntil) return upstream;
    let value = env.EXIT_ODDS_RPC_URL;
    if (env.EXIT_ODDS_RPC_SECRET_ID) {
      secretClient ??= new SecretsManagerClient({ maxAttempts: 2 });
      const result = await secretClient.send(new GetSecretValueCommand({ SecretId: env.EXIT_ODDS_RPC_SECRET_ID }));
      value = result.SecretString;
      if (value?.startsWith('{')) value = JSON.parse(value).url;
    }
    const url = new URL(value);
    if (url.protocol !== 'https:' && !(env.EXIT_ODDS_CHAIN === 'localnet' && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) {
      throw new Error('Invalid RPC endpoint');
    }
    upstream = url.href;
    upstreamUntil = Date.now() + 300_000;
    verifiedUntil = 0;
    return upstream;
  }
  async function relay(url, body) {
    return boundedJson(await request(url, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(7500),
    }));
  }
  async function ready(url, config) {
    if (Date.now() < verifiedUntil) return;
    if (verifying) return verifying;
    verifying = (async () => {
      const deployment = PHOENIX[config.phoenix];
      const [genesis, accounts] = await Promise.all([
        relay(url, { jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
        relay(url, { jsonrpc: '2.0', id: 2, method: 'getMultipleAccounts', params: [
          [config.program, deployment.program, deployment.config, config.market, config.mint],
          { commitment: 'confirmed', encoding: 'base64', dataSlice: { offset: 0, length: 0 } },
        ] }),
      ]);
      if (typeof genesis.result !== 'string' || genesis.result.startsWith('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')
          || (config.chain !== 'localnet' && !genesis.result.startsWith(GENESIS_PREFIX[config.chain]))) {
        throw new Error('RPC is on the wrong cluster');
      }
      const [exit, phoenix, global, book, mint] = accounts.result?.value ?? [];
      if (!exit?.executable || !phoenix?.executable || global?.owner !== deployment.program || book?.owner !== deployment.program || mint?.owner !== TOKEN) {
        throw new Error('The funded-order and Phoenix programs or settlement mint are unavailable');
      }
      verifiedUntil = Date.now() + 30_000;
    })();
    try { await verifying; }
    finally { verifying = undefined; }
  }

  return async (event) => {
    const method = event.requestContext?.http?.method;
    const path = event.rawPath;
    if (method === 'GET' && path === '/healthz') return json(200, { status: 'ok' });
    if (!((method === 'GET' && path === '/v1/config') || (method === 'POST' && path === '/v1/rpc'))) {
      return json(404, { error: 'Route not found' });
    }
    if (env.EXIT_ODDS_ORDERS_ENABLED === 'false') {
      return json(503, { error: 'Funded orders will open when a Phoenix SOL market is available on this test network.' });
    }
    let accepted;
    try {
      const config = publicConfig(env);
      if (method === 'POST') {
        if (event.isBase64Encoded || typeof event.body !== 'string' || Buffer.byteLength(event.body) > MAX_BODY) {
          return json(413, { error: 'Request body too large or unsupported' });
        }
        let input;
        try { input = JSON.parse(event.body); }
        catch { return json(400, { error: 'Invalid JSON request' }); }
        const pilotRequest = config.chain === 'localnet' && pilot?.supports(input?.method) && input.jsonrpc === '2.0'
          && ['string', 'number'].includes(typeof input.id) && String(input.id).length <= 100
          && Array.isArray(input.params) && input.params.length <= 4;
        accepted = pilotRequest ? input : normalizeRpc(input, config);
        if (!accepted) {
          return json(200, { jsonrpc: '2.0', id: input?.id ?? null, error: { code: -32602, message: 'RPC request is outside the supported Exit Odds methods or parameters.' } });
        }
      }
      const url = await rpcUrl();
      await ready(url, config);
      if (method === 'GET') return json(200, { ...config, ...(config.chain === 'localnet' && pilot ? { testPilot: true } : {}) }, 15);
      if (config.chain === 'localnet' && pilot?.supports(accepted.method)) {
        const result = await pilot.run(accepted.method, accepted.params, config, PHOENIX[config.phoenix]);
        return json(200, { jsonrpc: '2.0', id: accepted.id, result });
      }
      if (accepted.method === 'exitOddsOrderBook') {
        if (!book || Date.now() >= book.expires) {
          const pending = readDepth(body => relay(url, body), config, PHOENIX[config.phoenix].program);
          book = { expires: Date.now() + 3000, pending };
        }
        return json(200, { jsonrpc: '2.0', id: accepted.id, result: depthAtFloor(await book.pending, BigInt(accepted.params[0])) });
      }
      const result = await relay(url, accepted);
      return json(200, result);
    } catch (error) {
      if (accepted && error instanceof PilotError) {
        return json(200, { jsonrpc: '2.0', id: accepted.id, error: { code: -32001, message: error.message } });
      }
      console.warn(JSON.stringify({ status: 503, route: path, method: accepted?.method ?? method }));
      if (accepted) {
        return json(200, { jsonrpc: '2.0', id: accepted.id, error: { code: -32000, message: 'The Exit Odds network is temporarily unavailable.' } });
      }
      return json(503, { error: 'The funded-order program and Phoenix SOL market must be available on the configured network.' });
    }
  };
}

export const handler = createHandler();
