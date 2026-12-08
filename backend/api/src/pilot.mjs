import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  buildDepositFundsIx, buildEmberDepositIx, buildRegisterTraderIx, getEmberStateAddress, getEmberVaultAddress, Side,
} from '@ellipsis-labs/rise';
import {
  createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync, getMint,
} from '@solana/spl-token';
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction } from '@solana/web3.js';
import { enablePilotTrader, instruction, loadPilotMarket, pilotTrader, readPilotDepth, readPilotPosition, restingOrder, starterBuy } from './pilot-market.mjs';
import { maxExitSol, planQuotes, quoteAtoms, quoteOffer, quoteSizes, readDraftOffers, reclaimQuote } from './pilot-quotes.mjs';

const methods = new Set(['exitOddsTestPosition', 'exitOddsPreparePosition', 'exitOddsSubmitPosition', 'exitOddsRequestQuotes']);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const key = value => new PublicKey(value);
const randomId = () => randomBytes(8).readBigUInt64LE();
const signersFor = '302a300506032b6570032100';
const setupWindowMs = 43_000;
const testGas = 20_000_000;

export class PilotError extends Error {}

function assertPilot(condition, message) {
  if (!condition) throw new PilotError(message);
}

function walletAddress(value) {
  assertPilot(typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value), 'Enter a valid Solana wallet address.');
  try {
    const wallet = key(value);
    assertPilot(wallet.toBase58() === value && PublicKey.isOnCurve(wallet.toBytes()), 'Use a wallet that can sign transactions.');
    return wallet;
  } catch {
    throw new PilotError('Use a wallet that can sign transactions.');
  }
}

function verifyRequest(wallet, market, intent, expires, proof) {
  const now = Math.floor(Date.now() / 1000);
  assertPilot(Number.isSafeInteger(expires) && expires >= now && expires <= now + 90, 'The quote request expired. Sign a fresh request.');
  assertPilot(typeof proof === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(proof), 'A wallet signature is required.');
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from(signersFor, 'hex'), wallet.toBuffer()]), type: 'spki', format: 'der' });
  const request = typeof intent === 'string'
    ? `Exit Odds isolated test network\nFunded quote request\nWallet: ${wallet}\nSell floor: ${intent}\nExpires: ${expires}`
    : `Exit Odds isolated test network\nFunded exit market\nWallet: ${wallet}\nMarket: ${market}\nKeep at least: ${intent.keep} SOL\nSell floor: ${intent.floor}\nWindow starts: ${intent.startsAt ?? 'Next window'}\nExpires: ${expires}`;
  assertPilot(verify(null, Buffer.from(request), publicKey, Buffer.from(proof, 'base64')), 'The quote request signature does not match this wallet.');
}

async function confirm(connection, transaction) {
  const signature = await connection.sendRawTransaction(transaction.serialize(), { preflightCommitment: 'confirmed', maxRetries: 2 });
  for (let index = 0; index < 20; index++) {
    const { value: [observed] } = await connection.getSignatureStatuses([signature]);
    assertPilot(!observed?.err, 'The network rejected the transaction. Refresh the ticket and retry.');
    if (observed?.confirmationStatus === 'confirmed' || observed?.confirmationStatus === 'finalized') return signature;
    await wait(400);
  }
  throw new PilotError('Transaction confirmation is pending. Refresh the ticket before retrying.');
}

export function createPilot(env) {
  if (env.EXIT_ODDS_CHAIN !== 'localnet' || !env.EXIT_ODDS_PILOT_SIGNERS || !isAbsolute(env.EXIT_ODDS_PILOT_SIGNERS)) return null;
  const url = new URL(env.EXIT_ODDS_RPC_URL);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
  const connection = new Connection(url.href, 'confirmed');
  const pending = new Map();
  let queue = Promise.resolve();
  let queued = 0;
  let desks;

  function serialize(work) {
    assertPilot(queued < 12, 'The test network is busy. Try again shortly.');
    queued += 1;
    const current = queue.then(work).finally(() => { queued -= 1; });
    queue = current.catch(() => {});
    return current;
  }

  async function signer(name) {
    const bytes = await readFile(join(env.EXIT_ODDS_PILOT_SIGNERS, `${name}.json`), 'utf8');
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(bytes)));
  }

  async function getDesks(mint) {
    desks ??= Promise.all([signer('payer'), signer('taker1'), signer('orderbookTrader')]).then(async ([admin, maker, liquidity]) => {
      const state = await getMint(connection, mint);
      if (!state.mintAuthority?.equals(admin.publicKey) || state.decimals !== 6) throw new Error('The isolated test mint authority is invalid');
      return { admin, maker, liquidity };
    }).catch(error => { desks = undefined; throw error; });
    return desks;
  }

  async function transaction(payer, instructions, signers) {
    const block = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction({ ...block, feePayer: payer }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...instructions);
    tx.partialSign(...signers);
    return tx;
  }

  async function prepare(config, venue, wallet, openingSol) {
    const address = wallet.toBase58();
    const current = await readPilotPosition(connection, venue, address);
    if (current.lots !== 0n) return { complete: true };
    const now = Date.now();
    for (const [owner, request] of pending) if (request.expires <= now) pending.delete(owner);
    const prior = pending.get(address);
    if (prior && prior.registered === current.registered && prior.openingSol === openingSol) return { packet: prior.packet, stage: prior.stage };
    assertPilot(prior || pending.size < 48, 'The test setup queue is full. Try again shortly.');

    const mint = key(config.mint);
    const { admin, maker, liquidity } = await getDesks(mint);
    const payer = liquidity.publicKey;
    assertPilot(![admin, maker, liquidity].some(role => role.publicKey.equals(wallet)), 'Choose a separate test wallet.');
    assertPilot(await connection.getBalance(payer, 'confirmed') >= 1_000_000_000, 'The test setup sponsor is temporarily unavailable.');
    let tx;
    const stage = current.registered ? 'position' : 'account';
    if (current.registered) {
      const depth = await readPilotDepth(connection, venue);
      assertPilot(depth.markTicks > 0n, 'The Phoenix mark is stale. Retry after the next price update.');
      const bestBid = depth.bids[0]?.[0] ?? 0n;
      const anchor = bestBid > depth.markTicks ? bestBid : depth.markTicks;
      const openingPrice = anchor + 1n;
      const lots = openingSol * venue.lotsPerSol;
      const available = depth.asks.reduce((total, [price, size]) => price <= openingPrice ? total + size : total, 0n);
      const instructions = [];
      if (available < lots) {
        instructions.push(restingOrder(venue, payer.toBase58(), Side.Ask, lots - available, openingPrice, randomId(), depth.slot + 120n));
      }
      instructions.push(starterBuy(venue, address, lots, openingPrice, randomId()));
      tx = await transaction(payer, instructions, [liquidity]);
    } else {
      const trader = pilotTrader(venue, address);
      const collateral = key(venue.collateralMint);
      const token = getAssociatedTokenAddressSync(mint, wallet);
      const collateralToken = getAssociatedTokenAddressSync(collateral, wallet);
      const collateralAmount = 1_000n * quoteAtoms;
      const [emberState, emberVault] = await Promise.all([getEmberStateAddress(venue.program.programAddress), getEmberVaultAddress(venue.program.programAddress)]);
      tx = await transaction(payer, [
        SystemProgram.transfer({ fromPubkey: payer, toPubkey: wallet, lamports: testGas }),
        createAssociatedTokenAccountIdempotentInstruction(payer, token, wallet, mint),
        createAssociatedTokenAccountIdempotentInstruction(payer, collateralToken, wallet, collateral),
        createMintToInstruction(mint, token, admin.publicKey, collateralAmount + 200n * quoteAtoms),
        instruction(buildEmberDepositIx({
          owner: address, inputMint: config.mint, outputMint: venue.collateralMint, inputTokenAccount: token.toBase58(),
          outputTokenAccount: collateralToken.toBase58(), emberState, emberVault, amount: collateralAmount,
        })),
        instruction(buildRegisterTraderIx({
          ...venue.program, payer: payer.toBase58(), trader: address, traderAccount: trader.toBase58(),
          maxPositions: 32n, traderPdaIndex: 0, traderSubaccountIndex: 0,
        })),
        enablePilotTrader(venue, admin.publicKey.toBase58(), trader.toBase58()),
        instruction(buildDepositFundsIx({
          ...venue.program, trader: address, traderAccount: trader.toBase58(), mint: venue.collateralMint, globalVault: venue.globalVault,
          traderTokenAccount: collateralToken.toBase58(), globalTraderIndex: venue.marketAccounts.globalTraderIndex,
          activeTraderBuffer: venue.marketAccounts.activeTraderBuffer, amount: collateralAmount,
        })),
      ], [liquidity, admin]);
    }
    const packet = tx.serialize({ requireAllSignatures: false }).toString('base64');
    pending.set(address, { packet, stage, expires: now + setupWindowMs, registered: current.registered, openingSol, message: tx.serializeMessage() });
    return { packet, stage };
  }

  async function submit(wallet, packet) {
    const address = wallet.toBase58();
    const request = pending.get(address);
    assertPilot(request && Date.now() < request.expires, 'The test setup packet expired. Request a fresh packet.');
    assertPilot(typeof packet === 'string' && packet.length <= 1644 && /^[A-Za-z0-9+/]+={0,2}$/.test(packet), 'The signed setup packet is invalid.');
    let tx;
    try { tx = Transaction.from(Buffer.from(packet, 'base64')); }
    catch { throw new PilotError('The signed setup packet is invalid.'); }
    assertPilot(tx.serializeMessage().equals(request.message) && tx.verifySignatures(), 'The setup instructions changed or a wallet signature is missing.');
    const signature = await confirm(connection, tx);
    pending.delete(address);
    return { signature, stage: request.stage };
  }

  async function requestQuotes(config, venue, wallet, form) {
    const [intent, expires, proof] = form;
    const legacy = typeof intent === 'string';
    const floor = legacy ? intent : intent?.floor;
    const startsAt = legacy ? null : intent?.startsAt;
    assertPilot(typeof floor === 'string' && /^[1-9]\d{0,12}$/.test(floor), 'Enter a valid sell floor.');
    assertPilot(legacy || (typeof intent.keep === 'string' && /^[1-9]\d{0,2}$/.test(intent.keep)
      && (startsAt === null || Number.isSafeInteger(startsAt))), 'Enter a whole-SOL amount and a valid exit window.');
    verifyRequest(wallet, config.market, intent, expires, proof);
    const atomsPerTick = venue.lotsPerSol * venue.tickSize;
    const floorAtoms = BigInt(floor);
    assertPilot(floorAtoms % atomsPerTick === 0n, 'Align the sell floor to the Phoenix tick size.');
    const floorTicks = floorAtoms / atomsPerTick;
    const address = wallet.toBase58();
    const current = await readPilotPosition(connection, venue, address);
    const initialLots = current.lots;
    const whole = initialLots / venue.lotsPerSol;
    const minimum = legacy ? (whole > maxExitSol ? maxExitSol : whole) : BigInt(intent.keep);
    assertPilot(quoteSizes(initialLots, venue.lotsPerSol, minimum).length > 0,
      'Choose a whole-SOL exit within your current long and the 100 SOL claim cap.');
    const mint = key(config.mint);
    const program = key(config.program);
    const { admin, maker, liquidity } = await getDesks(mint);
    const traderAccount = pilotTrader(venue, address);
    const [clock, accounts] = await Promise.all([
      connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY),
      connection.getProgramAccounts(program, { filters: [{ dataSize: 306 }, { memcmp: { offset: 97, bytes: address } }] }),
    ]);
    if (!clock || clock.data.length < 40) throw new Error('The validator clock is unavailable');
    const now = Number(clock.data.readBigInt64LE(32));
    assertPilot(startsAt === null || (startsAt >= now + 15 && startsAt <= now + 3600), 'Schedule the exit between 15 seconds and one hour from the network time.');
    const existing = readDraftOffers(accounts, maker.publicKey);
    assertPilot(!existing.some(offer => offer.state === 1 && offer.start + 30 > now), 'Your funded exit is locked. Submit it during its exit window.');
    assertPilot(!existing.some(offer => offer.state === 0 && offer.expiry > now && offer.floor !== floorTicks), 'A funded quote is still open at a different sell floor.');
    for (const offer of existing.filter(item => item.state === 0 && item.expiry <= now || item.state === 1 && item.start + 30 <= now).slice(0, 3)) {
      const refund = await transaction(maker.publicKey, [reclaimQuote(program, maker.publicKey, mint, offer.pubkey)], [maker]);
      await confirm(connection, refund);
    }

    const depth = await readPilotDepth(connection, venue, current.traderId);
    const { quotes, requestedAvailable } = planQuotes({
      initialLots, lotsPerSol: venue.lotsPerSol, minimum, floor: floorTicks, tickSize: venue.tickSize, now, startsAt,
    }, depth, existing);
    if (quotes.length === 0) return { signatures: [], requestedAvailable };

    const makerToken = getAssociatedTokenAddressSync(mint, maker.publicKey);
    const makerBalance = BigInt((await connection.getTokenAccountBalance(makerToken)).value.amount);
    const required = quotes.reduce((sum, quote) => sum + quote.exitLots / venue.lotsPerSol * quoteAtoms, 0n);
    if (makerBalance < required) {
      const refill = await transaction(liquidity.publicKey, [createMintToInstruction(mint, makerToken, admin.publicKey, required - makerBalance)], [liquidity, admin]);
      await confirm(connection, refill);
    }

    const instructions = quotes.flatMap(quote => quoteOffer(program, maker.publicKey, mint, venue, {
      ...quote, wallet, traderAccount, initialLots, floor: floorTicks,
    }));
    return { signatures: [await confirm(connection, await transaction(maker.publicKey, instructions, [maker]))], requestedAvailable };
  }

  return {
    supports: method => methods.has(method),
    async run(method, params, config, deployment) {
      const expected = { exitOddsTestPosition: 1, exitOddsPreparePosition: 1, exitOddsSubmitPosition: 2, exitOddsRequestQuotes: 4 };
      assertPilot(params.length === expected[method] || (method === 'exitOddsPreparePosition' && params.length === 2), 'The test network request is invalid.');
      const wallet = walletAddress(params[0]);
      if (method === 'exitOddsSubmitPosition') return serialize(() => submit(wallet, params[1]));
      const venue = await loadPilotMarket(connection, config, deployment);
      if (method === 'exitOddsTestPosition') {
        const value = await readPilotPosition(connection, venue, wallet.toBase58());
        return { registered: value.registered, lots: value.lots.toString(), lotsPerSol: venue.lotsPerSol.toString() };
      }
      if (method === 'exitOddsPreparePosition') {
        const opening = params.length === 2 ? params[1] : '10';
        assertPilot(typeof opening === 'string' && /^[1-9]\d{0,2}$/.test(opening) && BigInt(opening) <= maxExitSol,
          'Choose a test long from 1 to 100 whole SOL.');
        return serialize(() => prepare(config, venue, wallet, BigInt(opening)));
      }
      return serialize(() => requestQuotes(config, venue, wallet, params.slice(1)));
    },
  };
}
