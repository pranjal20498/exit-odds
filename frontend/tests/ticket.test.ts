import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { calculateFill, compareCost, quotes } from '../src/ticket.ts';
import { ATOMS_PER_USDC, priceTicks, priceUsd } from '../src/chain/contract.ts';

test('the two position sizes keep their exact maximum spend', () => {
  assert.deepEqual(quotes.map(compareCost), [3500, 2900]);
});

test('the same order pays the full claim at 42 SOL and zero at 64 SOL', () => {
  assert.deepEqual(calculateFill(70, 42), { filled: 42, remaining: 28, payoutCents: 7000, pays: true });
  assert.deepEqual(calculateFill(70, 64), { filled: 64, remaining: 6, payoutCents: 0, pays: false });
  assert.equal(calculateFill(70, 56).pays, false);
  assert.equal(calculateFill(70, 0).pays, true);
  assert.throws(() => calculateFill(70, 71), RangeError);
});

test('converts the Phoenix sell floor and preserves the quoted trim cost cap', () => {
  const lotsPerSol = 100n;
  const tickSize = 100n;
  const floor = priceTicks('59.88', lotsPerSol, tickSize);
  const reference = priceTicks('60', lotsPerSol, tickSize);
  assert.equal(floor, 5988n);
  assert.equal(reference, 6000n);
  assert.equal(priceUsd(floor, lotsPerSol, tickSize), 59.88);
  const adverseMove = (reference - floor) * 30n * lotsPerSol * tickSize;
  assert.equal(adverseMove, 3_600_000n);
  assert.ok(adverseMove < 8n * ATOMS_PER_USDC);
  assert.throws(() => priceTicks('59.881', lotsPerSol, tickSize), /aligned/);
});
