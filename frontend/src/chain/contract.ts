import {
  ComputeBudgetProgram, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction,
} from '@solana/web3.js';
import type { AccountMeta } from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { Buffer } from 'buffer';

export const ATOMS_PER_USDC = 1_000_000n;
export const OFFER_BYTES = 306;
export const OFFER_TRADER_OFFSET = 97;
export const OFFER_MAKER_OFFSET = 1;
export const WINDOW_SECONDS = 30;

export const states = ['Offered', 'Accepted', 'Underfilled', 'Filled', 'Expired', 'Unclaimed'] as const;
export type OfferState = typeof states[number];

export type Terms = {
  trader: PublicKey;
  traderAccount: PublicKey;
  market: PublicKey;
  nonce: bigint;
  startsAt: number;
  offerExpiresAt: number;
  initialLots: bigint;
  exitLots: bigint;
  lotsPerSol: bigint;
  exitLimitTicks: bigint;
  trimLimitTicks: bigint;
  referenceTicks: bigint;
  maxTrimCost: bigint;
  premium: bigint;
};

export type Offer = {
  address: PublicKey;
  maker: PublicKey;
  phoenix: PublicKey;
  mint: PublicKey;
  terms: Terms;
  state: OfferState;
  fillLots: bigint;
  decidedAt: number;
};

export type NativeAccounts = {
  phoenix: PublicKey;
  log: PublicKey;
  config: PublicKey;
  assetMap: PublicKey;
  book: PublicKey;
  spline: PublicKey;
  index: PublicKey[];
  buffer: PublicKey[];
};

const read = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const write = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const signer = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: true, isWritable: true });

export function nonceBytes(nonce: bigint) {
  const buffer = Buffer.alloc(16);
  buffer.writeBigUInt64LE(nonce & ((1n << 64n) - 1n));
  buffer.writeBigUInt64LE(nonce >> 64n, 8);
  return buffer;
}

export function offerAddress(program: PublicKey, maker: PublicKey, terms: Terms) {
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(terms.exitLots);
  return PublicKey.findProgramAddressSync(
    [Buffer.from('offer'), maker.toBuffer(), terms.traderAccount.toBuffer(), nonceBytes(terms.nonce), size],
    program,
  )[0];
}

function intentAddress(program: PublicKey, terms: Terms) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('intent'), terms.traderAccount.toBuffer(), nonceBytes(terms.nonce)], program,
  )[0];
}

export const tokenAddress = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

export function decodeOffer(address: PublicKey, data: Buffer): Offer {
  if (data.length !== OFFER_BYTES || data[0] !== 1 || !states[data[289]]) {
    throw new Error('Invalid Exit Odds offer account.');
  }
  const key = (offset: number) => new PublicKey(data.subarray(offset, offset + 32));
  const unsigned = (offset: number) => data.readBigUInt64LE(offset);
  const timestamp = (offset: number) => Number(data.readBigInt64LE(offset));
  return {
    address, maker: key(1), phoenix: key(33), mint: key(65),
    terms: {
      trader: key(97), traderAccount: key(129), market: key(161),
      nonce: unsigned(193) | unsigned(201) << 64n,
      startsAt: timestamp(209), offerExpiresAt: timestamp(217),
      initialLots: unsigned(225), exitLots: unsigned(233), lotsPerSol: unsigned(241),
      exitLimitTicks: unsigned(249), trimLimitTicks: unsigned(257), referenceTicks: unsigned(265),
      maxTrimCost: unsigned(273), premium: unsigned(281),
    },
    state: states[data[289]], fillLots: unsigned(290), decidedAt: timestamp(298),
  };
}

export function fundInstructions(program: PublicKey, maker: PublicKey, mint: PublicKey, venue: NativeAccounts, terms: Terms) {
  const offer = offerAddress(program, maker, terms);
  const vault = tokenAddress(offer, mint);
  const makerToken = tokenAddress(maker, mint);
  const data = Buffer.alloc(193);
  terms.trader.toBuffer().copy(data, 1);
  terms.traderAccount.toBuffer().copy(data, 33);
  terms.market.toBuffer().copy(data, 65);
  nonceBytes(terms.nonce).copy(data, 97);
  data.writeBigInt64LE(BigInt(terms.startsAt), 113);
  data.writeBigInt64LE(BigInt(terms.offerExpiresAt), 121);
  [
    terms.initialLots, terms.exitLots, terms.lotsPerSol, terms.exitLimitTicks,
    terms.trimLimitTicks, terms.referenceTicks, terms.maxTrimCost, terms.premium,
  ].forEach((value, index) => data.writeBigUInt64LE(value, 129 + 8 * index));
  return [
    createAssociatedTokenAccountIdempotentInstruction(maker, vault, offer, mint),
    createAssociatedTokenAccountIdempotentInstruction(maker, tokenAddress(terms.trader, mint), terms.trader, mint),
    new TransactionInstruction({
      programId: program, data,
      keys: [
        signer(maker), write(offer), write(vault), write(makerToken), read(mint),
        read(venue.phoenix), read(venue.config), read(venue.book), read(SystemProgram.programId), read(TOKEN_PROGRAM_ID),
      ],
    }),
  ];
}

export function orderInstructions(program: PublicKey, offer: Offer, venue: NativeAccounts, action: 'accept' | 'exercise') {
  const { address, maker, mint, terms } = offer;
  const lock = action === 'accept' ? [write(intentAddress(program, terms))] : [];
  const system = action === 'accept' ? [read(SystemProgram.programId)] : [];
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
    new TransactionInstruction({
      programId: program, data: Buffer.from([action === 'accept' ? 1 : 2, venue.index.length]),
      keys: [
        signer(terms.trader), write(address), ...lock, write(tokenAddress(address, mint)),
        write(tokenAddress(terms.trader, mint)), write(tokenAddress(maker, mint)),
        read(mint), read(SYSVAR_INSTRUCTIONS_PUBKEY), ...system, read(TOKEN_PROGRAM_ID),
        read(venue.phoenix), read(venue.log), write(venue.config), write(terms.traderAccount),
        write(venue.assetMap), write(venue.book), write(venue.spline),
        ...venue.index.map(write), ...venue.buffer.map(write),
      ],
    }),
  ];
}

export function reclaimInstruction(program: PublicKey, offer: Offer) {
  const { address, maker, mint } = offer;
  return new TransactionInstruction({
    programId: program, data: Buffer.from([3]),
    keys: [write(address), write(tokenAddress(address, mint)), write(tokenAddress(maker, mint)), read(mint), read(TOKEN_PROGRAM_ID)],
  });
}

export function parseDecimal(input: string, precision: number) {
  const match = input.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match || (match[2]?.length ?? 0) > precision || match[1].length > 18) {
    throw new Error(`Enter a positive number with up to ${precision} decimal places.`);
  }
  return BigInt(match[1] + (match[2] ?? '').padEnd(precision, '0'));
}

export function priceTicks(price: string, lotsPerSol: bigint, tickSize: bigint) {
  const atoms = parseDecimal(price, 6);
  const atomsPerTick = lotsPerSol * tickSize;
  if (atoms === 0n || atomsPerTick <= 0n || atoms % atomsPerTick !== 0n) {
    throw new Error('Choose a price aligned to the Phoenix SOL tick size.');
  }
  return atoms / atomsPerTick;
}

export const priceUsd = (ticks: bigint, lotsPerSol: bigint, tickSize: bigint) =>
  Number(ticks * lotsPerSol * tickSize) / Number(ATOMS_PER_USDC);
