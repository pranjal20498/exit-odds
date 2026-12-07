import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { PublicKey, Transaction, type TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import type { Release } from './venue';

type Connect = { connect(): Promise<{ accounts: readonly WalletAccount[] }> };
type Events = { on(event: 'change', listener: (change: { accounts?: readonly WalletAccount[] }) => void): () => void };
type Sign = { signTransaction(input: {
  account: WalletAccount;
  transaction: Uint8Array;
  chain?: `solana:${string}`;
}): Promise<readonly { signedTransaction: Uint8Array }[]> };

export type Session = { wallet: Wallet; account: WalletAccount };
type SignMessage = { signMessage(input: { account: WalletAccount; message: Uint8Array }): Promise<readonly {
  signedMessage: Uint8Array; signature: Uint8Array;
}[]> };

export function canSign(wallet: Wallet) {
  return !!wallet.features['standard:connect'] && !!wallet.features['solana:signTransaction'];
}

export async function connect(wallet: Wallet): Promise<Session> {
  const feature = wallet.features['standard:connect'] as Connect;
  const result = await feature.connect();
  const account = result.accounts.find(item => item.features.includes('solana:signTransaction'));
  if (!account) throw new Error('Select a Solana signing account in your wallet.');
  return { wallet, account };
}

export function watchWallet(session: Session, listener: () => void) {
  const events = session.wallet.features['standard:events'] as Events | undefined;
  return events?.on('change', ({ accounts }) => {
    if (accounts && !accounts.some(account => account.address === session.account.address)) listener();
  });
}

export async function signLegacyTransaction(release: Release, session: Session, transaction: Transaction) {
  const feature = session.wallet.features['solana:signTransaction'] as Sign;
  const input = { account: session.account, transaction: transaction.serialize({ requireAllSignatures: false, verifySignatures: false }) };
  const chain = `solana:${release.chain}` as const;
  const [signed] = await feature.signTransaction(release.chain === 'localnet' ? input : { ...input, chain });
  if (!signed) throw new Error('The wallet returned no signed transaction.');
  const signedTransaction = Transaction.from(signed.signedTransaction);
  if (!signedTransaction.serializeMessage().equals(transaction.serializeMessage()) || !signedTransaction.verifySignatures()) {
    throw new Error('The signed transaction changed the order terms or is missing a signature.');
  }
  return Buffer.from(signed.signedTransaction);
}

export async function signWalletMessage(session: Session, message: Uint8Array) {
  const feature = session.wallet.features['solana:signMessage'] as SignMessage | undefined;
  if (!feature || !session.account.features.includes('solana:signMessage')) throw new Error('Use a wallet that can sign quote requests.');
  const [signed] = await feature.signMessage({ account: session.account, message });
  if (!signed || !Buffer.from(signed.signedMessage).equals(Buffer.from(message))) throw new Error('The wallet changed the quote request.');
  return Buffer.from(signed.signature).toString('base64');
}

export async function signAndSend(
  release: Release, session: Session, instructions: TransactionInstruction[],
  submitted: (signature: string) => void,
) {
  const latest = await release.connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({ ...latest, feePayer: new PublicKey(session.account.address) }).add(...instructions);
  const signed = await signLegacyTransaction(release, session, transaction);
  const signature = await release.connection.sendRawTransaction(signed, { preflightCommitment: 'confirmed' });
  submitted(signature);
  for (let attempt = 0; attempt < 35; attempt++) {
    const [{ value: [result] }, height] = await Promise.all([
      release.connection.getSignatureStatuses([signature]),
      release.connection.getBlockHeight('confirmed'),
    ]);
    if (result?.err) throw new Error('Transaction rejected. Refresh the claim before retrying.');
    if (result?.confirmationStatus === 'confirmed' || result?.confirmationStatus === 'finalized') return signature;
    if (!result && height > latest.lastValidBlockHeight) throw new Error('The transaction expired. Refresh the claim before retrying.');
    await new Promise(resolve => setTimeout(resolve, 900));
  }
  throw new Error('Confirmation is still pending. View the submitted transaction before retrying.');
}
