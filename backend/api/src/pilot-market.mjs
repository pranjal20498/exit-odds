import { AccountRole } from '@solana/kit';
import { PublicKey, TransactionInstruction } from '@solana/web3.js';
import {
  DISCRIMINANTS, buildPlaceMarketOrderIx, buildPlacePostOnlyOrderIx, decodeActiveTraderBuffer,
  decodeGlobalConfiguration, decodeGlobalTraderIndex, decodeOrderbook, decodeOrderbookHeader, decodePerpAssetMap, decodeTrader,
  SelfTradeBehavior, Side,
} from '@ellipsis-labs/rise';
import { summarizeDepth } from './orderbook.mjs';

const key = value => new PublicKey(value);

export function instruction(ix) {
  return new TransactionInstruction({
    programId: key(ix.programAddress),
    keys: ix.accounts.map(({ address, role }) => ({
      pubkey: key(address),
      isWritable: role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER,
      isSigner: role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER,
    })),
    data: Buffer.from(ix.data),
  });
}

export async function loadPilotMarket(connection, config, deployment) {
  const phoenix = key(deployment.program);
  const market = key(config.market);
  const [globalAccount, marketAccount] = await connection.getMultipleAccountsInfo([key(deployment.config), market], {
    dataSlice: { offset: 0, length: 8192 },
  });
  if (!globalAccount?.owner.equals(phoenix) || !marketAccount?.owner.equals(phoenix)) throw new Error('The test market accounts are unavailable');
  const global = decodeGlobalConfiguration(globalAccount.data);
  const header = decodeOrderbookHeader(marketAccount.data);
  if (String(header.assetSymbol) !== 'SOL' || global.quoteDecimals !== 6 || header.baseLotsDecimals < 0 || header.baseLotsDecimals > 9 || header.tickSizeInQuoteLotsPerBaseLot <= 0n) {
    throw new Error('The isolated SOL market configuration is invalid');
  }
  const [index, active] = await connection.getMultipleAccountsInfo([key(global.globalTraderIndexHeaderKey), key(global.activeTraderBufferHeaderKey)], {
    dataSlice: { offset: 0, length: 64 },
  });
  if (!index?.owner.equals(phoenix) || !active?.owner.equals(phoenix) || index.data.length < 54 || active.data.length < 54) {
    throw new Error('The Phoenix trader arenas are unavailable');
  }
  const indexCount = index.data.readUInt16LE(52);
  const bufferCount = active.data.readUInt16LE(52);
  if (!indexCount || !bufferCount || indexCount + bufferCount > 24) throw new Error('The test market trader arenas exceed packet limits');

  const arenas = (prefix, count) => Array.from({ length: count }, (_, number) => {
    const suffix = Buffer.alloc(2);
    suffix.writeUInt16LE(number);
    return PublicKey.findProgramAddressSync([Buffer.from(prefix), suffix], phoenix)[0].toBase58();
  });
  const program = {
    programAddress: deployment.program,
    logAuthorityAddress: PublicKey.findProgramAddressSync([Buffer.from('log')], phoenix)[0].toBase58(),
    globalConfigurationAddress: deployment.config,
  };
  const marketAccounts = {
    ...program,
    perpAssetMap: global.perpAssetMapKey,
    orderbook: config.market,
    splineCollection: PublicKey.findProgramAddressSync([Buffer.from('spline'), market.toBuffer()], phoenix)[0].toBase58(),
    globalTraderIndex: arenas('global_trader_index', indexCount),
    activeTraderBuffer: arenas('active_trader_buffer', bufferCount),
  };
  return {
    program, marketAccounts, phoenix,
    globalVault: global.globalVaultKey, collateralMint: global.canonicalTokenMintKey,
    asset: header.assetId, lotsPerSol: 10n ** BigInt(header.baseLotsDecimals), tickSize: header.tickSizeInQuoteLotsPerBaseLot,
  };
}

export function pilotTrader(venue, wallet) {
  return PublicKey.findProgramAddressSync([Buffer.from('trader'), key(wallet).toBuffer(), Buffer.alloc(2)], venue.phoenix)[0];
}

export async function readPilotDepth(connection, venue, traderId) {
  const { context, value: [market, assets] } = await connection.getMultipleAccountsInfoAndContext([
    key(venue.marketAccounts.orderbook), key(venue.marketAccounts.perpAssetMap),
  ]);
  if (!market?.owner.equals(venue.phoenix) || !assets?.owner.equals(venue.phoenix)) {
    throw new Error('The Phoenix book or mark price is unavailable');
  }
  const book = decodeOrderbook(market.data);
  const metadata = decodePerpAssetMap(assets.data).metadata.entries.find(
    entry => entry.value.staticMarketParams.marketAccount === venue.marketAccounts.orderbook
      && entry.value.staticMarketParams.assetId === venue.asset,
  );
  const price = metadata?.value.oraclePrice.markPrice.price;
  const slot = BigInt(context.slot);
  const markTicks = price && price.ticks > 0n && price.slot <= slot && slot - price.slot <= 150n ? price.ticks : 0n;
  const { bids, asks } = summarizeDepth(book, slot, traderId);
  const atomsPerTick = venue.lotsPerSol * venue.tickSize;
  const asTicks = levels => levels.map(([atoms, lots]) => [atoms / atomsPerTick, lots]);
  return { bids: asTicks(bids), asks: asTicks(asks), slot, markTicks, takerFeeMicro: BigInt(book.header.defaultTakerFeeMicro) };
}

export async function readPilotPosition(connection, venue, wallet) {
  const address = pilotTrader(venue, wallet);
  const { globalTraderIndex, activeTraderBuffer } = venue.marketAccounts;
  const [trader, ...arenas] = await connection.getMultipleAccountsInfo([address, ...globalTraderIndex.map(key), ...activeTraderBuffer.map(key)]);
  if (!trader) return { registered: false, lots: 0n };
  if (!trader.owner.equals(venue.phoenix) || arenas.some(account => !account?.owner.equals(venue.phoenix))) {
    throw new Error('The test trader accounts are invalid');
  }
  const state = decodeTrader(trader.data);
  if (state.authority !== wallet || state.key !== address.toBase58()) throw new Error('The test trader has a different authority');
  const index = decodeGlobalTraderIndex(arenas.slice(0, globalTraderIndex.length).map(account => account.data));
  const node = index.entries.find(entry => entry.trader === state.key);
  if (!node) {
    return { registered: true, lots: state.positions.entries.find(entry => entry.key === BigInt(venue.asset))?.value.baseLotPosition ?? 0n };
  }
  const buffer = decodeActiveTraderBuffer(arenas.slice(globalTraderIndex.length).map(account => account.data));
  const position = buffer.entries.find(entry => entry.id.traderId === node.nodeIndex && entry.id.assetId === venue.asset);
  return { registered: true, traderId: node.nodeIndex, lots: position?.value.kind === 'position' ? position.value.value.position.baseLotPosition : 0n };
}

export function enablePilotTrader(venue, admin, trader) {
  // The Rise local network uses the exchange authority to enable these six test trader capabilities.
  const payload = Buffer.alloc(16);
  payload.writeUInt32LE(6);
  for (let capability = 0; capability < 6; capability++) {
    payload[4 + capability * 2] = capability;
    payload[5 + capability * 2] = 1;
  }
  const { program, marketAccounts } = venue;
  return instruction({
    programAddress: program.programAddress,
    accounts: [
      ...[program.programAddress, program.logAuthorityAddress, program.globalConfigurationAddress]
        .map(address => ({ address, role: AccountRole.READONLY })),
      { address: admin, role: AccountRole.READONLY_SIGNER },
      ...[admin, trader, ...marketAccounts.globalTraderIndex, ...marketAccounts.activeTraderBuffer]
        .map(address => ({ address, role: AccountRole.WRITABLE })),
    ],
    data: Buffer.concat([DISCRIMINANTS.SET_TRADER_CAPABILITIES_DELEGATED, payload]),
  });
}

export function restingOrder(venue, wallet, side, lots, priceInTicks, clientOrderId, lastValidSlot = null) {
  return instruction(buildPlacePostOnlyOrderIx({
    ...venue.marketAccounts, trader: wallet, traderAccount: pilotTrader(venue, wallet).toBase58(),
    orderPacket: { side, priceInTicks, numBaseLots: lots, clientOrderId, lastValidSlot, slide: false, cancelExisting: false, orderFlags: 0 },
  }));
}

export function starterBuy(venue, wallet, lots, priceInTicks, clientOrderId) {
  return instruction(buildPlaceMarketOrderIx({
    ...venue.marketAccounts, trader: wallet, traderAccount: pilotTrader(venue, wallet).toBase58(),
    orderPacket: {
      side: Side.Bid, priceInTicks, numBaseLots: lots, minBaseLotsToFill: lots, numQuoteLots: null, minQuoteLotsToFill: 0n,
      selfTradeBehavior: SelfTradeBehavior.Abort, matchLimit: null, clientOrderId, lastValidSlot: null, orderFlags: 0, cancelExisting: false,
    },
  }));
}
