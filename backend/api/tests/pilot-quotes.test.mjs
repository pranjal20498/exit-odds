import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { planQuotes, quoteSizes } from '../src/pilot-quotes.mjs';

const terms = {
  initialLots: 2400n, lotsPerSol: 100n, minimum: 13n, floor: 5988n, tickSize: 100n, now: 100, startsAt: 140,
};
const depth = { bids: [[6000n, 800n], [5990n, 1300n]], markTicks: 6000n, takerFeeMicro: 500n };

test('prices a custom tranche and full-position alternative against the same live book and window', () => {
  const { quotes: [smaller, full], requestedAvailable } = planQuotes(terms, depth, []);
  assert.equal(requestedAvailable, true);
  assert.deepEqual([smaller.exitLots, full.exitLots], [1300n, 2400n]);
  assert.deepEqual([smaller.trimFloor, smaller.reference, smaller.trimCap], [5990n, 6000n, 1_431_100n]);
  assert.equal(full.trimCap, 0n);
  assert.equal(smaller.start, 140);
  assert.equal(full.expiry, 135);
  assert.deepEqual(full.nonce, smaller.nonce);
  const thin = planQuotes(terms, { ...depth, bids: [[6000n, 1100n]] }, []).quotes;
  assert.ok(thin[0].premium > smaller.premium);
  assert.ok(thin[1].premium > full.premium);
});

test('skips an unsupported trim and accepts fractional starting positions up to the claim cap', () => {
  const unavailable = planQuotes(terms, { ...depth, bids: [[6000n, 1000n]] }, []);
  assert.equal(unavailable.requestedAvailable, false);
  assert.deepEqual(unavailable.quotes.map(quote => quote.exitLots), [2400n]);
  assert.deepEqual(quoteSizes(4907n, 100n, 34n), [34n, 49n]);
  assert.deepEqual(quoteSizes(12000n, 100n, 80n), [80n, 100n]);
  assert.deepEqual(quoteSizes(2400n, 100n, 25n), []);
});

test('reuses an open market for a retry and keeps a separately scheduled window independent', () => {
  const [smaller, full] = planQuotes(terms, depth, []).quotes;
  const existing = { ...full, initialLots: terms.initialLots, floor: terms.floor, state: 0 };
  assert.deepEqual(planQuotes({ ...terms, now: 120 }, depth, [existing]).quotes, [smaller]);
  assert.deepEqual(planQuotes(terms, depth, [existing, { ...existing, exitLots: smaller.exitLots }]), {
    quotes: [], requestedAvailable: true,
  });
  assert.notDeepEqual(planQuotes({ ...terms, startsAt: 150 }, depth, [existing]).quotes[0].nonce, full.nonce);
});
