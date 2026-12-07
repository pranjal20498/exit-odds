import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import {
  buildDepositFundsIx, buildEmberDepositIx, buildRegisterTraderIx, decodeOrderbook, getEmberStateAddress, getEmberVaultAddress, Side,
} from '@ellipsis-labs/rise';
import {
  createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync, getMint,
} from '@solana/spl-token';
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SystemProgram, Transaction } from '@solana/web3.js';
import { summarizeDepth } from './orderbook.mjs';
import { enablePilotTrader, instruction, loadPilotMarket, pilotTrader, readPilotPosition, restingOrder, starterBuy } from './pilot-market.mjs';
import { planQuotes, quoteAtoms, quoteOffer, readDraftOffers, reclaimQuote } from './pilot-quotes.mjs';

const methods = new Set(['exitOddsTestPosition', 'exitOddsPreparePosition', 'exitOddsSubmitPosition', 'exitOddsRequestQuotes']);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const key = value => new PublicKey(value);
const randomId = () => randomBytes(8).readBigUInt64LE();
const signersFor = '302a300506032b6570032100';
const setupWindowMs = 43_000;
const testGas = 20_000_000;
const initialPosition = 100n;
const referenceAtoms = 60n * quoteAtoms;
const trimAtoms = 59_880_000n;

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

function verifyRequest(wallet, floor, expires, proof) {
  const now = Math.floor(Date.now() / 1000);
  assertPilot(Number.isSafeInteger(expires) && expires >= now && expires <= now + 90, 'The quote request expired. Sign a fresh request.');
  assertPilot(typeof proof === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(proof), 'A wallet signature is required.');
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from(signersFor, 'hex'), wallet.toBuffer()]), type: 'spki', format: 'der' });
  const request = `Exit Odds isolated test network\nFunded quote request\nWallet: ${wallet}\nSell floor: ${floor}\nExpires: ${expires}`;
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

  async function prepare(config, venue, wallet) {
    const address = wallet.toBase58();
    const current = await readPilotPosition(connection, venue, address);
    if (current.lots !== 0n) return { complete: true };
    const now = Date.now();
    for (const [owner, request] of pending) if (request.expires <= now) pending.delete(owner);
    const prior = pending.get(address);
    if (prior && prior.registered === current.registered) return { packet: prior.packet, stage: prior.stage };
    assertPilot(pending.size < 48, 'The test setup queue is full. Try again shortly.');

    const mint = key(config.mint);
    const { admin, maker, liquidity } = await getDesks(mint);
    const payer = liquidity.publicKey;
    assertPilot(![admin, maker, liquidity].some(role => role.publicKey.equals(wallet)), 'Choose a separate test wallet.');
    assertPilot(await connection.getBalance(payer, 'confirmed') >= 1_000_000_000, 'The test setup sponsor is temporarily unavailable.');
    let tx;
    const stage = current.registered ? 'position' : 'account';
    if (current.registered) {
      const atomsPerTick = venue.lotsPerSol * venue.tickSize;
      const anchor = referenceAtoms / atomsPerTick;
      const openingPrice = anchor + 1n;
      const lots = initialPosition * venue.lotsPerSol;
      tx = await transaction(payer, [
        restingOrder(venue, payer.toBase58(), Side.Ask, lots, openingPrice, randomId()),
        starterBuy(venue, address, lots, openingPrice, randomId()),
      ], [liquidity]);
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
    pending.set(address, { packet, stage, expires: now + setupWindowMs, registered: current.registered, message: tx.serializeMessage() });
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
    const [floor, expires, proof] = form;
    assertPilot(typeof floor === 'string' && /^[1-9]\d{0,12}$/.test(floor), 'Enter a valid sell floor.');
    verifyRequest(wallet, floor, expires, proof);
    const atomsPerTick = venue.lotsPerSol * venue.tickSize;
    const floorAtoms = BigInt(floor);
    assertPilot(floorAtoms % atomsPerTick === 0n, 'Align the sell floor to the Phoenix tick size.');
    const floorTicks = floorAtoms / atomsPerTick;
    const address = wallet.toBase58();
    const current = await readPilotPosition(connection, venue, address);
    const initialLots = current.lots;
    assertPilot(initialLots > 0n && initialLots <= 100n * venue.lotsPerSol && initialLots % venue.lotsPerSol === 0n,
      'Set up a whole-SOL test long of up to 100 SOL before requesting funded quotes.');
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
    const existing = readDraftOffers(accounts, maker.publicKey);
    assertPilot(!existing.some(offer => offer.state === 1 && offer.start + 30 > now), 'Your funded exit is locked. Submit it during its exit window.');
    assertPilot(!existing.some(offer => offer.state === 0 && offer.expiry > now && offer.floor !== floorTicks), 'A funded quote is still open at a different sell floor.');
    for (const offer of existing.filter(item => item.state === 0 && item.expiry <= now || item.state === 1 && item.start + 30 <= now).slice(0, 3)) {
      const refund = await transaction(maker.publicKey, [reclaimQuote(program, maker.publicKey, mint, offer.pubkey)], [maker]);
      await confirm(connection, refund);
    }

    const quotes = planQuotes(initialLots, venue.lotsPerSol, floorTicks, now, existing);
    if (quotes.length === 0) return { signatures: [] };

    const makerToken = getAssociatedTokenAddressSync(mint, maker.publicKey);
    const makerBalance = BigInt((await connection.getTokenAccountBalance(makerToken)).value.amount);
    const required = quotes.reduce((sum, quote) => sum + quote.exitLots / venue.lotsPerSol * quoteAtoms, 0n);
    if (makerBalance < required) {
      const refill = await transaction(liquidity.publicKey, [createMintToInstruction(mint, makerToken, admin.publicKey, required - makerBalance)], [liquidity, admin]);
      await confirm(connection, refill);
    }

    const level = referenceAtoms / atomsPerTick;
    const book = await connection.getAccountInfo(key(config.market));
    if (!book?.owner.equals(venue.phoenix)) throw new Error('The Phoenix book is unavailable');
    const depth = summarizeDepth(decodeOrderbook(book.data), BigInt(await connection.getSlot('confirmed')));
    const visible = depth.bids.reduce((sum, [price, lots]) => price >= referenceAtoms ? sum + lots : sum, 0n);
    const target = 72n * venue.lotsPerSol;
    if (visible < target && (depth.asks[0]?.[0] ?? referenceAtoms + atomsPerTick) > referenceAtoms) {
      const refill = restingOrder(venue, liquidity.publicKey.toBase58(), Side.Bid, target - visible, level, randomId());
      await confirm(connection, await transaction(liquidity.publicKey, [refill], [liquidity]));
    }

    const instructions = quotes.flatMap(quote => {
      const trims = initialLots > quote.exitLots;
      return quoteOffer(program, maker.publicKey, mint, venue, {
        ...quote, wallet, traderAccount, initialLots, floor: floorTicks,
        trimFloor: trims ? trimAtoms / atomsPerTick : 0n,
        reference: trims ? level : 0n, trimCap: trims ? 8n * quoteAtoms : 0n,
      });
    });
    return { signatures: [await confirm(connection, await transaction(maker.publicKey, instructions, [maker]))] };
  }

  return {
    supports: method => methods.has(method),
    async run(method, params, config, deployment) {
      const expected = { exitOddsTestPosition: 1, exitOddsPreparePosition: 1, exitOddsSubmitPosition: 2, exitOddsRequestQuotes: 4 };
      assertPilot(params.length === expected[method], 'The test network request is invalid.');
      const wallet = walletAddress(params[0]);
      if (method === 'exitOddsSubmitPosition') return serialize(() => submit(wallet, params[1]));
      const venue = await loadPilotMarket(connection, config, deployment);
      if (method === 'exitOddsTestPosition') {
        const value = await readPilotPosition(connection, venue, wallet.toBase58());
        return { registered: value.registered, lots: value.lots.toString(), lotsPerSol: venue.lotsPerSol.toString() };
      }
      if (method === 'exitOddsPreparePosition') return serialize(() => prepare(config, venue, wallet));
      return serialize(() => requestQuotes(config, venue, wallet, params.slice(1)));
    },
  };
}
