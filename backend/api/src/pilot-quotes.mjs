import { randomBytes } from 'node:crypto';
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

export const quoteAtoms = 1_000_000n;
export const maxExitSol = 100n;
const readonly = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const writable = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const signer = pubkey => ({ pubkey, isSigner: true, isWritable: true });
const token = (owner, mint) => getAssociatedTokenAddressSync(mint, owner, true);
const newNonce = () => randomBytes(16);

export function quoteOffer(program, maker, mint, venue, terms) {
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(terms.exitLots);
  const [offer] = PublicKey.findProgramAddressSync([
    Buffer.from('offer'), maker.toBuffer(), terms.traderAccount.toBuffer(), terms.nonce, size,
  ], program);
  const vault = token(offer, mint);
  const data = Buffer.alloc(193);
  terms.wallet.toBuffer().copy(data, 1);
  terms.traderAccount.toBuffer().copy(data, 33);
  new PublicKey(venue.marketAccounts.orderbook).toBuffer().copy(data, 65);
  terms.nonce.copy(data, 97);
  data.writeBigInt64LE(BigInt(terms.start), 113);
  data.writeBigInt64LE(BigInt(terms.expiry), 121);
  [terms.initialLots, terms.exitLots, venue.lotsPerSol, terms.floor, terms.trimFloor, terms.reference, terms.trimCap, terms.premium]
    .forEach((value, index) => data.writeBigUInt64LE(value, 129 + 8 * index));
  return [
    createAssociatedTokenAccountIdempotentInstruction(maker, vault, offer, mint),
    createAssociatedTokenAccountIdempotentInstruction(maker, token(terms.wallet, mint), terms.wallet, mint),
    new TransactionInstruction({ programId: program, data, keys: [
      signer(maker), writable(offer), writable(vault), writable(token(maker, mint)), readonly(mint), readonly(venue.phoenix),
      readonly(new PublicKey(venue.program.globalConfigurationAddress)), readonly(new PublicKey(venue.marketAccounts.orderbook)),
      readonly(SystemProgram.programId), readonly(TOKEN_PROGRAM_ID),
    ] }),
  ];
}

export function reclaimQuote(program, maker, mint, offer) {
  return new TransactionInstruction({ programId: program, data: Buffer.from([3]), keys: [
    writable(offer), writable(token(offer, mint)), writable(token(maker, mint)), readonly(mint), readonly(TOKEN_PROGRAM_ID),
  ] });
}

export function readDraftOffers(accounts, maker) {
  return accounts.filter(({ account }) => account.data.subarray(1, 33).equals(maker.toBuffer()))
    .map(({ pubkey, account: { data } }) => ({
      pubkey, nonce: data.slice(193, 209), start: Number(data.readBigInt64LE(209)), expiry: Number(data.readBigInt64LE(217)),
      initialLots: data.readBigUInt64LE(225), exitLots: data.readBigUInt64LE(233), floor: data.readBigUInt64LE(249), state: data[289],
    }));
}

const min = (left, right) => left < right ? left : right;
const max = (left, right) => left > right ? left : right;
const ceil = (amount, divisor) => (amount + divisor - 1n) / divisor;

export function quoteSizes(initialLots, lotsPerSol, minimum) {
  const largest = min(initialLots / lotsPerSol, maxExitSol);
  if (minimum > largest || minimum < 1n) return [];
  return largest === minimum ? [minimum] : [minimum, largest];
}

function priceQuote(exitSol, terms, depth) {
  const { initialLots, lotsPerSol, floor, tickSize } = terms;
  const exitLots = exitSol * lotsPerSol;
  const trimLots = initialLots - exitLots;
  let trimRemaining = trimLots;
  let trimFloor = 0n;
  let eligible = 0n;
  for (const [price, available] of depth.bids) {
    const used = min(trimRemaining, available);
    if (used) trimFloor = price;
    trimRemaining -= used;
    if (price >= floor) eligible += available - used;
  }
  if (trimRemaining > 0n || (trimLots > 0n && depth.markTicks <= 0n)) return null;

  const reference = trimLots > 0n ? depth.markTicks : 0n;
  const adverse = max(reference - trimFloor, 0n) * trimLots * tickSize;
  // A price improvement can increase taker fees. Reserve for the better of the mark and top bid,
  // plus rounding up for every lot as the conservative bound on the number of matches.
  const feeNotional = max(depth.bids[0]?.[0] ?? 0n, reference) * trimLots * tickSize;
  const fees = ceil(feeNotional * max(depth.takerFeeMicro, 0n), quoteAtoms) + trimLots;
  const threshold = ceil(exitLots * 4n, 5n);
  const shortfall = max(threshold - eligible, 0n);
  const premiumBps = 1500n + ceil(5000n * shortfall, threshold);
  return {
    exitLots, trimFloor, reference, trimCap: adverse + fees,
    premium: ceil(exitSol * quoteAtoms * premiumBps, 10_000n),
  };
}

export function planQuotes(terms, depth, existing) {
  const { initialLots, lotsPerSol, minimum, floor, now, startsAt } = terms;
  const matching = existing.find(offer => offer.state === 0 && offer.expiry > now && offer.initialLots === initialLots
    && offer.floor === floor && (startsAt === null || offer.start === startsAt));
  const start = matching?.start ?? startsAt ?? now + 60;
  const expiry = matching?.expiry ?? Math.min(now + 50, start - 5);
  const nonce = matching?.nonce ?? newNonce();
  const active = existing.filter(offer => offer.state === 0 && offer.expiry > now && offer.nonce.equals(nonce));
  const sizes = quoteSizes(initialLots, lotsPerSol, minimum);
  const quotes = sizes.filter(size => !active.some(offer => offer.exitLots === size * lotsPerSol))
    .map(size => priceQuote(size, terms, depth))
    .filter(Boolean)
    .map(quote => ({ ...quote, nonce, start, expiry }));
  const requestedAvailable = [...active, ...quotes].some(offer => offer.exitLots === minimum * lotsPerSol);
  return { quotes, requestedAvailable };
}
