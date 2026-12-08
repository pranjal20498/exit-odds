import { decodeOrderbook } from '@ellipsis-labs/rise';

export function summarizeDepth(book, slot, excludeTraderId) {
  const lotsPerSol = 10n ** BigInt(book.header.baseLotsDecimals);
  const atomsPerTick = lotsPerSol * book.header.tickSizeInQuoteLotsPerBaseLot;
  function levels(orders, descending) {
    const prices = new Map();
    for (const { order, orderId } of orders) {
      if (excludeTraderId !== undefined && order.traderPositionId?.traderId === excludeTraderId) continue;
      if (order.lastValidSlot !== null && order.lastValidSlot < slot) continue;
      if (order.isConditionalOrder || order.isStopLoss || order.numBaseLotsRemaining === 0n) continue;
      const price = orderId.priceInTicks * atomsPerTick;
      prices.set(price, (prices.get(price) ?? 0n) + order.numBaseLotsRemaining);
    }
    return [...prices].sort(([a], [b]) => a === b ? 0 : (a > b) === descending ? -1 : 1);
  }
  return { lotsPerSol, bids: levels(book.bids, true), asks: levels(book.asks, false) };
}

export async function readDepth(relay, config, owner) {
  const data = await relay({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [config.market, { encoding: 'base64', commitment: 'confirmed' }] });
  const account = data.result?.value;
  const slot = data.result?.context?.slot;
  if (!Number.isSafeInteger(slot) || account?.owner !== owner || !Array.isArray(account.data) || account.data[1] !== 'base64') {
    throw new Error('The Phoenix order book is unavailable');
  }
  const book = decodeOrderbook(Buffer.from(account.data[0], 'base64'));
  if (String(book.header.assetSymbol) !== 'SOL' || book.header.baseLotsDecimals < 0 || book.header.baseLotsDecimals > 9 || book.header.tickSizeInQuoteLotsPerBaseLot <= 0n) {
    throw new Error('The Phoenix order book has invalid market units');
  }
  return { ...summarizeDepth(book, BigInt(slot)), slot, observedAt: Date.now() };
}

export function depthAtFloor(snapshot, floor) {
  const display = levels => levels.slice(0, 8).map(([price, lots]) => ({ price: price.toString(), lots: lots.toString() }));
  return {
    slot: snapshot.slot, observedAt: snapshot.observedAt,
    lotsPerSol: snapshot.lotsPerSol.toString(),
    eligibleLots: snapshot.bids.reduce((sum, [price, lots]) => price >= floor ? sum + lots : sum, 0n).toString(),
    bids: display(snapshot.bids), asks: display(snapshot.asks),
  };
}
