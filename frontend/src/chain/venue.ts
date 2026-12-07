import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { getAccount, getMint, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { Buffer } from 'buffer';
import {
  ATOMS_PER_USDC, decodeOffer, offerAddress, OFFER_BYTES, OFFER_MAKER_OFFSET, OFFER_TRADER_OFFSET, tokenAddress,
  type NativeAccounts, type Offer,
} from './contract';

const deployments = {
  production: {
    program: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih',
    configuration: '2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ',
    log: 'GdxfTLSsdSY37G6fZoYtdGDSfgFnbT2EmRpuePZxWShS',
  },
  beta: {
    program: 'phDEVv4w6BcfkLrLNeXr8HhhgQxnxziVGXpGPcaadMf',
    configuration: '3CkM38UaZW6nyTJku4ABE5jjS5AComQErrkd55LGTfxa',
    log: '8Q1zeC7qAPUhJ2ncHAW8N1TGcpMVDsSxdSBPLaE8G2ab',
  },
} as const;

export async function configuration() {
  const endpoint = import.meta.env.VITE_EXIT_ODDS_API_URL?.trim();
  if (endpoint) {
    const api = new URL(endpoint);
    if (api.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(api.hostname)) {
      throw new Error('The funded-orders service requires HTTPS.');
    }
    const base = api.href.replace(/\/$/, '');
    const response = await fetch(`${base}/v1/config`, { signal: AbortSignal.timeout(10_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? 'The funded-orders service is unavailable.');
    return makeRelease(`${base}/v1/rpc`, result);
  }
  const url = import.meta.env.VITE_EXIT_ODDS_RPC_URL;
  const program = import.meta.env.VITE_EXIT_ODDS_PROGRAM;
  const market = import.meta.env.VITE_EXIT_ODDS_SOL_MARKET;
  const mint = import.meta.env.VITE_EXIT_ODDS_USDC_MINT;
  if (!url || !program || !market || !mint) return null;
  if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) {
    throw new Error('Configure the funded-orders service for a hosted network.');
  }
  return makeRelease(url, { program, market, mint, chain: 'localnet', phoenix: import.meta.env.VITE_EXIT_ODDS_PHOENIX });
}

function makeRelease(url: string, settings: Record<string, unknown>) {
  const { program, market, mint, chain, phoenix } = settings;
  if (typeof program !== 'string' || typeof market !== 'string' || typeof mint !== 'string'
    || (chain !== 'devnet' && chain !== 'testnet' && chain !== 'localnet')) {
    throw new Error('The funded-orders service returned an invalid network configuration.');
  }
  const deployment = deployments[phoenix === 'beta' ? 'beta' : 'production'];
  return {
    connection: new Connection(url, 'confirmed'),
    program: new PublicKey(program),
    book: new PublicKey(market),
    mint: new PublicKey(mint),
    chain,
    testPilot: chain === 'localnet' && settings.testPilot === true,
    phoenix: new PublicKey(deployment.program),
    config: new PublicKey(deployment.configuration),
    log: new PublicKey(deployment.log),
  } as const;
}

export type Release = NonNullable<Awaited<ReturnType<typeof configuration>>>;

export type Venue = NativeAccounts & {
  lotsPerSol: bigint;
  tickSize: bigint;
};

export async function getVenue(release: Release): Promise<Venue> {
  const { connection, program, book, mint, phoenix, config, log } = release;
  const { decodeGlobalConfiguration, decodeOrderbookHeader } = await import('@ellipsis-labs/rise');
  const [ownInfo, phoenixInfo, configInfo, bookInfo] = await connection.getMultipleAccountsInfo([program, phoenix, config, book], {
    dataSlice: { offset: 0, length: 8192 },
  });
  if (!ownInfo?.executable || !phoenixInfo?.executable || !configInfo?.owner.equals(phoenix) || !bookInfo?.owner.equals(phoenix)) {
    throw new Error('Exit Odds and Phoenix SOL perpetuals must both be available on this network.');
  }
  const [mintInfo, firstIndex, firstBuffer] = await (async () => {
    const decoded = decodeGlobalConfiguration(configInfo.data);
    if (decoded.accountKey !== config.toBase58() || decoded.quoteDecimals !== 6) {
      throw new Error('Unexpected Phoenix exchange configuration.');
    }
    const index = new PublicKey(decoded.globalTraderIndexHeaderKey);
    const buffer = new PublicKey(decoded.activeTraderBufferHeaderKey);
    const [mintInfo, arenaHeaders] = await Promise.all([
      getMint(connection, mint, 'confirmed', TOKEN_PROGRAM_ID),
      connection.getMultipleAccountsInfo([index, buffer], { dataSlice: { offset: 0, length: 64 } }),
    ]);
    return [mintInfo, ...arenaHeaders] as const;
  })();
  if (mintInfo.decimals !== 6 || !firstIndex?.owner.equals(phoenix) || !firstBuffer?.owner.equals(phoenix)) {
    throw new Error('The settlement mint or Phoenix trader state is unavailable.');
  }
  const headers = decodeGlobalConfiguration(configInfo.data);
  // Both Rise multi-arena header types store their arena count at byte 52.
  const indexCount = firstIndex.data.readUInt16LE(52);
  const bufferCount = firstBuffer.data.readUInt16LE(52);
  if (!indexCount || !bufferCount || indexCount + bufferCount > 24) {
    throw new Error('Phoenix account configuration exceeds the order limits.');
  }
  const addresses = (seed: string, count: number) => Array.from({ length: count }, (_, index) => {
    const suffix = Buffer.alloc(2);
    suffix.writeUInt16LE(index);
    return PublicKey.findProgramAddressSync([Buffer.from(seed), suffix], phoenix)[0];
  });
  const market = decodeOrderbookHeader(bookInfo.data);
  if (String(market.assetSymbol) !== 'SOL' || market.baseLotsDecimals < 0 || market.tickSizeInQuoteLotsPerBaseLot <= 0n) {
    throw new Error('The configured market is not a supported Phoenix SOL perpetual.');
  }
  return {
    phoenix, log, config, book,
    assetMap: new PublicKey(headers.perpAssetMapKey),
    spline: PublicKey.findProgramAddressSync([Buffer.from('spline'), book.toBuffer()], phoenix)[0],
    index: addresses('global_trader_index', indexCount),
    buffer: addresses('active_trader_buffer', bufferCount),
    lotsPerSol: 10n ** BigInt(market.baseLotsDecimals),
    tickSize: market.tickSizeInQuoteLotsPerBaseLot,
  };
}

export async function readOffers(release: Release, wallet: PublicKey, venue: Venue) {
  const { connection, program, mint } = release;
  const filters = (offset: number) => [
    { dataSize: OFFER_BYTES }, { memcmp: { offset, bytes: wallet.toBase58() } },
  ];
  const [incoming, outgoing, clock] = await Promise.all([
    connection.getProgramAccounts(program, { filters: filters(OFFER_TRADER_OFFSET) }),
    connection.getProgramAccounts(program, { filters: filters(OFFER_MAKER_OFFSET) }),
    connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY),
  ]);
  if (!clock || clock.data.length < 40) throw new Error('Network clock is unavailable.');
  const now = Number(clock.data.readBigInt64LE(32));
  const decode = ({ pubkey, account }: (typeof incoming)[number]) => decodeOffer(pubkey, account.data);
  const eligible = (offer: Offer) => offer.mint.equals(mint)
    && offer.phoenix.equals(venue.phoenix)
    && offer.terms.market.equals(venue.book)
    && offer.terms.lotsPerSol === venue.lotsPerSol
    && offerAddress(program, offer.maker, offer.terms).equals(offer.address);
  return { now, incoming: incoming.map(decode).filter(eligible), outgoing: outgoing.map(decode).filter(eligible) };
}

export async function isFunded(release: Release, offer: Offer) {
  try {
    const vault = await getAccount(release.connection, tokenAddress(offer.address, offer.mint));
    return vault.owner.equals(offer.address) && vault.mint.equals(offer.mint)
      && !vault.isFrozen && !vault.delegate && !vault.closeAuthority
      && vault.amount >= (offer.terms.exitLots / offer.terms.lotsPerSol) * ATOMS_PER_USDC;
  } catch (error) {
    if (error instanceof Error && ['TokenAccountNotFoundError', 'TokenInvalidAccountOwnerError'].includes(error.name)) return false;
    throw error;
  }
}

export function explorer(release: Release, type: 'tx' | 'address', value: string) {
  if (release.chain === 'localnet') return `/app?${new URLSearchParams({ record: type, id: value })}`;
  return `https://explorer.solana.com/${type}/${encodeURIComponent(value)}?cluster=${release.chain}`;
}

export function traderAddress(venue: Venue, wallet: PublicKey, index: number, subaccount: number) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('trader'), wallet.toBuffer(), Buffer.from([index, subaccount])], venue.phoenix,
  )[0];
}

export async function settlementSignature(release: Release, offer: Offer) {
  const entries = await release.connection.getSignaturesForAddress(offer.address, { limit: 12 }, 'confirmed');
  const expected = offer.state === 'Expired' || offer.state === 'Unclaimed' ? 3 : 2;
  const offset = expected === 3 ? 0 : 1;
  for (const entry of entries) {
    if (entry.err) continue;
    const result = await release.connection.getTransaction(entry.signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    });
    if (!result || result.meta?.err || result.transaction.message.version !== 'legacy') continue;
    const message = result.transaction.message;
    const keys = message.getAccountKeys();
    const settles = message.compiledInstructions.some(ix =>
      keys.get(ix.programIdIndex)?.equals(release.program) &&
      keys.get(ix.accountKeyIndexes[offset])?.equals(offer.address) &&
      ix.data[0] === expected);
    if (settles) return entry.signature;
  }
  return null;
}
