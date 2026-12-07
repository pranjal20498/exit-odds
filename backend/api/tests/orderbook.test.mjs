import assert from 'node:assert/strict';
import { test } from 'node:test';
import { depthAtFloor, summarizeDepth } from '../src/orderbook.mjs';

test('aggregates live bids in descending price and counts the exact floor', () => {
  const order = (priceInTicks, numBaseLotsRemaining, overrides = {}) => ({
    orderId: { priceInTicks },
    order: { numBaseLotsRemaining, lastValidSlot: null, ...overrides },
  });
  const snapshot = summarizeDepth({
    header: { baseLotsDecimals: 2, tickSizeInQuoteLotsPerBaseLot: 100n },
    bids: [order(5987n, 50n), order(5988n, 300n), order(6000n, 200n), order(5988n, 25n),
      order(6100n, 500n, { lastValidSlot: 30n }), order(6000n, 10n, { lastValidSlot: 31n }),
      order(6099n, 1000n, { isConditionalOrder: true })],
    asks: [order(6020n, 30n), order(6010n, 20n)],
  }, 31n);
  const depth = depthAtFloor(snapshot, 59_880_000n);
  assert.deepEqual(depth.bids, [{ price: '60000000', lots: '210' }, { price: '59880000', lots: '325' }, { price: '59870000', lots: '50' }]);
  assert.equal(depth.eligibleLots, '535');
  assert.deepEqual(depth.asks, [{ price: '60100000', lots: '20' }, { price: '60200000', lots: '30' }]);
});
