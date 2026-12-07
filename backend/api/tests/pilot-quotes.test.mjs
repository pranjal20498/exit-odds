import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { planQuotes } from '../src/pilot-quotes.mjs';

test('offers the two r8 choices under a single intent and recovers a partially funded request', () => {
  const lotsPerSol = 100n;
  const initialLots = 100n * lotsPerSol;
  const floor = 5988n;
  const [full, smaller] = planQuotes(initialLots, lotsPerSol, floor, 100, []);
  assert.deepEqual([full.exitLots, full.premium, smaller.exitLots, smaller.premium], [10000n, 35000000n, 7000n, 21000000n]);
  assert.equal(full.expiry, 150);
  assert.equal(smaller.start, 160);
  assert.deepEqual(full.nonce, smaller.nonce);
  const existing = { ...full, initialLots, floor, state: 0 };
  assert.deepEqual(planQuotes(initialLots, lotsPerSol, floor, 120, [existing]), [smaller]);
  assert.deepEqual(planQuotes(initialLots, lotsPerSol, floor, 120, [existing, { ...existing, exitLots: smaller.exitLots }]), []);
  assert.notDeepEqual(planQuotes(initialLots, lotsPerSol, floor, 150, [existing])[0].nonce, full.nonce);
});
