import { Transaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import type { Release } from './venue';
import { signLegacyTransaction, signWalletMessage, type Session } from './wallet';

async function pilot<T>(release: Release, method: string, params: unknown[]): Promise<T> {
  if (!release.testPilot) throw new Error('Test wallet services are unavailable.');
  const response = await fetch(release.connection.rpcEndpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(24_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 'test-wallet', method, params }),
  });
  if (!response.ok) throw new Error('The test network is busy. Try again shortly.');
  const data = await response.json();
  if (data.error || data.result === undefined) throw new Error(data.error?.message ?? 'The test network is temporarily unavailable.');
  return data.result;
}

export type TestPosition = { registered: boolean; lots: string; lotsPerSol: string };

export function testPosition(release: Release, address: string) {
  return pilot<TestPosition>(release, 'exitOddsTestPosition', [address]);
}

type Setup = { complete: true } | { packet: string; stage: string };
export async function openTestPosition(release: Release, session: Session, openingSol: bigint, progress: (step: string) => void) {
  const { address } = session.account;
  for (let step = 0; step < 3; step += 1) {
    const packet = await pilot<Setup>(release, 'exitOddsPreparePosition', [address, openingSol.toString()]);
    if ('complete' in packet) return;
    progress(packet.stage === 'position' ? `Signing the Phoenix order to open a ${openingSol} SOL long…` : 'Signing test wallet funding and Phoenix registration…');
    const transaction = Transaction.from(Buffer.from(packet.packet, 'base64'));
    const signed = await signLegacyTransaction(release, session, transaction);
    await pilot(release, 'exitOddsSubmitPosition', [address, signed.toString('base64')]);
  }
  const position = await testPosition(release, address);
  if (BigInt(position.lots) <= 0n) throw new Error('Position setup is incomplete. Refresh and retry.');
}

export async function fundedTestQuotes(release: Release, session: Session, floorAtoms: bigint, minimum: bigint, startsAt: number | null) {
  const { address } = session.account;
  const floor = floorAtoms.toString();
  const expires = Math.floor(Date.now() / 1000) + 70;
  const keep = minimum.toString();
  const message = new TextEncoder().encode(`Exit Odds isolated test network\nFunded exit market\nWallet: ${address}\nMarket: ${release.book.toBase58()}\nKeep at least: ${keep} SOL\nSell floor: ${floor}\nWindow starts: ${startsAt ?? 'Next window'}\nExpires: ${expires}`);
  const signature = await signWalletMessage(session, message);
  return pilot<{ signatures: string[]; requestedAvailable: boolean }>(release, 'exitOddsRequestQuotes', [
    address, { floor, keep, startsAt }, expires, signature,
  ]);
}
