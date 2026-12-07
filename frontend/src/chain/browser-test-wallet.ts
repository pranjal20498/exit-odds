import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { PublicKey, Transaction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import type { Session } from './wallet';

const chain = 'solana:localnet';
const walletName = 'Browser test wallet';
const store = 'keys';
const accountKey = 'test-account';

function complete<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function openKeys() {
  const request = indexedDB.open('exit-odds-test-wallet', 1);
  request.onupgradeneeded = () => request.result.createObjectStore(store);
  return complete(request);
}

async function acquireKeys() {
  if (!crypto.subtle || !('indexedDB' in window)) throw new Error('Use a browser with secure storage to create a test wallet.');
  const database = await openKeys();
  const saved = () => complete<CryptoKeyPair | undefined>(database.transaction(store).objectStore(store).get(accountKey));
  try {
    const existing = await saved();
    if (existing) return existing;
    const pair = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair;
    try {
      const transaction = database.transaction(store, 'readwrite');
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        transaction.objectStore(store).add(pair, accountKey);
      });
      return pair;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'ConstraintError') {
        const concurrent = await saved();
        if (concurrent) return concurrent;
      }
      throw error;
    }
  } finally { database.close(); }
}

export async function browserTestWallet(): Promise<Session> {
  const keys = await acquireKeys();
  const publicKey = new PublicKey(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)));
  const account: WalletAccount = {
    address: publicKey.toBase58(), publicKey: publicKey.toBytes(), chains: [chain],
    features: ['solana:signTransaction', 'solana:signMessage'],
  };
  async function sign(bytes: Uint8Array) {
    return new Uint8Array(await crypto.subtle.sign('Ed25519', keys.privateKey, Uint8Array.from(bytes)));
  }
  const wallet: Wallet = {
    name: walletName, version: '1.0.0', chains: [chain], accounts: [account],
    icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMiAxMiI+PHBhdGggZmlsbD0iIzI2NGZmZiIgZD0iTTAgMGgxMnYxMkgweiIvPjwvc3ZnPg==',
    features: {
      'solana:signTransaction': {
        async signTransaction(input: { transaction: Uint8Array }) {
          const transaction = Transaction.from(input.transaction);
          transaction.addSignature(publicKey, Buffer.from(await sign(transaction.serializeMessage())));
          return [{ signedTransaction: transaction.serialize({ requireAllSignatures: false }) }];
        },
      },
      'solana:signMessage': {
        async signMessage({ message }: { message: Uint8Array }) {
          return [{ signedMessage: message, signature: await sign(message) }];
        },
      },
    },
  };
  return { wallet, account };
}
