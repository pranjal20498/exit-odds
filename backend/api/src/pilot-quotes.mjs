import { randomBytes } from 'node:crypto';
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

export const quoteAtoms = 1_000_000n;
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

export function planQuotes(initialLots, lotsPerSol, floor, now, existing) {
  const whole = initialLots / lotsPerSol;
  const sizes = whole === 100n ? [100n, 70n] : [whole];
  const matching = existing.find(offer => offer.state === 0 && offer.expiry > now && offer.initialLots === initialLots && offer.floor === floor);
  const group = matching ?? { nonce: newNonce(), start: now + 60, expiry: now + 50 };
  return sizes.filter(size => !existing.some(offer => offer.state === 0 && offer.expiry > now && offer.nonce.equals(group.nonce) && offer.exitLots === size * lotsPerSol))
    .map(size => ({
      nonce: group.nonce, start: group.start, expiry: group.expiry,
      exitLots: size * lotsPerSol, premium: size === 100n ? 35n * quoteAtoms : size * 300_000n,
    }));
}
