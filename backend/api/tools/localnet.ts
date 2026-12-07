import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountRole, address } from '@solana/kit';
import {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import {
  FLICKER_PROGRAM_ADDRESS, HAWKEYE_PROGRAM_ADDRESS, SPL_TOKEN_PROGRAM_ADDRESS,
  Side, createMarketConfigBuilder, flight,
} from '@ellipsis-labs/rise';
import {
  SdkLocalnetContext, decodeFixtureInstruction, encodeOraclePriceUpdateData,
  findSdkLocalnetProgramPaths, getSdkLocalnetTransaction,
  markAndSpotOracleUpdateUsd, sdkLocalnetSeedBytes,
} from '@ellipsis-labs/rise/litesvm';

const programArtifact = fileURLToPath(new URL('../../program/target/deploy/exit_odds_program.so', import.meta.url));

async function launch() {
  const paths = findSdkLocalnetProgramPaths();
  if (!paths?.hawkeye || !paths.flight || !paths.flicker) {
    throw new Error('Provide the Phoenix Eternal, Ember, Hawkeye, Flight and Flicker SBF paths.');
  }
  const rpcPort = Number(process.env.EXIT_ODDS_LOCAL_RPC_PORT ?? '8899');
  if (!Number.isInteger(rpcPort) || rpcPort < 1024 || rpcPort > 65499) throw new Error('Choose a valid local RPC port.');
  const stored = process.env.EXIT_ODDS_NETWORK_DIR;
  const directory = stored ?? await mkdtemp(join(tmpdir(), 'exit-odds-localnet-'));
  const accounts = join(directory, 'accounts');
  const keys = join(directory, 'local-signers');
  await mkdir(accounts, { recursive: true, mode: 0o700 });
  await mkdir(keys, { recursive: true, mode: 0o700 });
  const programPath = join(directory, 'program-address');
  const program = await readFile(programPath, 'utf8').then(value => address(value.trim())).catch(async error => {
    if (error?.code !== 'ENOENT') throw error;
    const value = Keypair.generate().publicKey.toBase58();
    await writeFile(programPath, value, { mode: 0o600, flag: 'wx' });
    return address(value);
  });
  const marketConfig = createMarketConfigBuilder()
    .symbol('SOL').baseLotDecimals(2).tickSizeInQuoteLotsPerBaseLot(100n)
    .fees({ takerFeeMicro: 500, makerFeeMicro: 0 }).openInterestCap(1_000_000n).build();
  const { fixture } = await SdkLocalnetContext.builder(paths)
    .marketWithPrice(marketConfig, { value: 60_000n, expo: 3 }).build();
  const exchange = await SdkLocalnetContext.create(fixture, paths, [{ programId: address(program), path: programArtifact }]);
  // Initialize time-dependent market state before copying it to the running validator.
  const clock = exchange.vm.getClock();
  clock.unixTimestamp = BigInt(Math.floor(Date.now() / 1000));
  exchange.vm.setClock(clock);
  await exchange.executeSetup();
  const trader = exchange.getActor('taker0');
  const counterparty = exchange.getActor('taker1');
  const liquidity = exchange.getActor('orderbookTrader');
  await exchange.fundCollateral(trader, 'USDC', 1_000_000_000n);
  await exchange.fundCollateral(counterparty, 'USDC', 1_000_000_000n);
  await exchange.removeSplineLiquidity('SOL');
  await exchange.trySend([await exchange.postOnlyOrder(liquidity, 'SOL', Side.Ask, 100, 60)], liquidity);
  await exchange.trySend([await exchange.marketOrder(trader, 'SOL', Side.Bid, 100, 60)], trader);
  await exchange.trySend([await exchange.postOnlyOrder(liquidity, 'SOL', Side.Bid, 72, 60)], liquidity);

  const protocol = exchange.fixture.programs;
  const dumps = [protocol.phoenixEternal, protocol.ember, SPL_TOKEN_PROGRAM_ADDRESS, flight.FLIGHT_PROGRAM_ADDRESS]
    .flatMap(owner => exchange.vm.getProgramAccounts(address(owner)));
  for (const actor of [trader, counterparty, liquidity]) {
    const account = exchange.vm.getAccount(address(actor.pubkey));
    if (!account.exists) throw new Error('A local signer account is missing.');
    dumps.push(account);
    const signer = Keypair.fromSeed(sdkLocalnetSeedBytes(actor.seed, exchange.fixture));
    if (signer.publicKey.toBase58() !== actor.pubkey) throw new Error('Local signer derivation mismatch.');
    await writeFile(join(keys, `${actor.name}.json`), JSON.stringify([...signer.secretKey]), { mode: 0o600 });
  }
  const enablePilot = process.env.EXIT_ODDS_ENABLE_PILOT === 'true';
  if (enablePilot) {
    const payer = Keypair.fromSeed(sdkLocalnetSeedBytes('payer', exchange.fixture));
    const payerAccount = exchange.vm.getAccount(address(payer.publicKey.toBase58()));
    if (!payerAccount.exists) throw new Error('The test mint authority account is missing.');
    dumps.push(payerAccount);
    await writeFile(join(keys, 'payer.json'), JSON.stringify([...payer.secretKey]), { mode: 0o600 });
  }
  const oracle = Keypair.fromSeed(sdkLocalnetSeedBytes('price-oracle', exchange.fixture));
  const oracleAccount = exchange.vm.getAccount(address(oracle.publicKey.toBase58()));
  if (!oracleAccount.exists) throw new Error('The local oracle account is missing.');
  dumps.push(oracleAccount);
  const oracleTemplate = getSdkLocalnetTransaction(exchange.fixture, 'oracleSetPrices').instructions
    .find(instruction => instruction.name === 'updateOraclePrices');
  if (!oracleTemplate) throw new Error('The Phoenix oracle update template is missing.');
  const oracleUpdate = decodeFixtureInstruction(oracleTemplate);
  await Promise.all(dumps.filter(account => !account.executable).map(async account => {
    await writeFile(join(accounts, `${account.address}.json`), JSON.stringify({
      pubkey: account.address,
      account: {
        lamports: Number(account.lamports),
        data: [Buffer.from(account.data).toString('base64'), 'base64'],
        owner: account.programAddress,
        executable: false,
        rentEpoch: 0,
      },
    }));
  }));
  const rpcUrl = `http://127.0.0.1:${rpcPort}`;
  const frontendOrigin = process.env.EXIT_ODDS_FRONTEND_ORIGIN ?? 'http://127.0.0.1:5173';
  const apiPort = Number(process.env.EXIT_ODDS_API_PORT ?? '8787');
  if (!Number.isInteger(apiPort) || apiPort < 1024 || apiPort > 65535) {
    throw new Error('Choose a valid local API port.');
  }
  const apiEnvironment = {
    EXIT_ODDS_RPC_URL: rpcUrl,
    EXIT_ODDS_PROGRAM: program,
    EXIT_ODDS_SOL_MARKET: exchange.getMarket('SOL').orderbook,
    EXIT_ODDS_USDC_MINT: exchange.fakeUsdcMint(),
    EXIT_ODDS_CHAIN: 'localnet',
    EXIT_ODDS_PHOENIX: 'production',
    EXIT_ODDS_ORDERS_ENABLED: 'true',
    EXIT_ODDS_API_PORT: String(apiPort),
    EXIT_ODDS_FRONTEND_ORIGIN: new URL(frontendOrigin).origin,
    ...(enablePilot ? { EXIT_ODDS_PILOT_SIGNERS: keys } : {}),
  };
  const writeEnvironment = (name: string, values: Record<string, string>) =>
    writeFile(join(directory, name), Object.entries(values).map(([key, value]) => `export ${key}=${value}`).join('\n') + '\n');
  await writeEnvironment('frontend.env', { VITE_EXIT_ODDS_API_URL: `http://127.0.0.1:${apiPort}` });
  await writeEnvironment('api.env', apiEnvironment);
  process.stdout.write(`Local workspace ${directory}\nFrontend environment ${join(directory, 'frontend.env')}\nAPI environment ${join(directory, 'api.env')}\nLocal-only signer files ${keys}\n`);
  const programs = [
    [protocol.phoenixEternal, paths.phoenixEternal], [protocol.ember, paths.ember],
    [HAWKEYE_PROGRAM_ADDRESS, paths.hawkeye],
    [flight.FLIGHT_PROGRAM_ADDRESS, paths.flight],
    [FLICKER_PROGRAM_ADDRESS, paths.flicker],
    [program, programArtifact],
  ];
  const validator = spawn('solana-test-validator', [
    '--quiet', '--limit-ledger-size', '120000', '--ledger', join(directory, 'ledger'), '--account-dir', accounts,
    '--rpc-port', String(rpcPort), '--faucet-port', String(rpcPort + 2),
    '--gossip-port', String(rpcPort + 3), '--dynamic-port-range', `${rpcPort + 3}-${rpcPort + 50}`,
    ...programs.flatMap(([id, path]) => ['--upgradeable-program', id, path, 'none']),
  ], {
    stdio: 'inherit',
    env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? 'warn' },
  });
  const connection = new Connection(rpcUrl, 'confirmed');
  let stopped = false;
  let reportedReady = false;
  let sequence = 0n;
  let retries = 0;
  async function refreshOracle() {
    while (!stopped) {
      try {
        const blockhash = await connection.getLatestBlockhash();
        const tick = encodeOraclePriceUpdateData(
          BigInt(Date.now()) + sequence++,
          [markAndSpotOracleUpdateUsd('SOL', 60), markAndSpotOracleUpdateUsd('BTC', 100_000)],
        );
        const instruction = new TransactionInstruction({
          programId: new PublicKey(protocol.phoenixEternal),
          keys: oracleUpdate.accounts.map(account => ({
            pubkey: new PublicKey(account.address),
            isWritable: account.role === AccountRole.WRITABLE || account.role === AccountRole.WRITABLE_SIGNER,
            isSigner: account.role === AccountRole.READONLY_SIGNER || account.role === AccountRole.WRITABLE_SIGNER,
          })),
          data: Buffer.from(tick),
        });
        const transaction = new Transaction({ ...blockhash, feePayer: oracle.publicKey }).add(instruction);
        transaction.sign(oracle);
        const signature = await connection.sendRawTransaction(transaction.serialize(), { maxRetries: 1, preflightCommitment: 'confirmed' });
        if (!reportedReady) {
          for (let attempt = 0; attempt < 8 && !stopped; attempt++) {
            const { value: [status] } = await connection.getSignatureStatuses([signature]);
            if (status?.err) throw new Error('The validator rejected the Phoenix oracle update.');
            if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
              reportedReady = true;
              process.stdout.write('Phoenix SOL market ready on the local validator.\n');
              break;
            }
            await new Promise(resolve => setTimeout(resolve, 500));
          }
        }
      } catch (error) {
        if (reportedReady || ++retries % 10 === 0) process.stderr.write(`Oracle update failed: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      await new Promise(resolve => setTimeout(resolve, reportedReady ? 5000 : 1000));
    }
  }
  void refreshOracle();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => validator.kill(signal));
  validator.on('error', error => { stopped = true; process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
  validator.on('exit', (code, signal) => { stopped = true; if (!signal && code !== 0) process.exitCode = code ?? 1; });
}

void launch().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
