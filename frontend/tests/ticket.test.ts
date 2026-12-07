import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { calculateFill, compareCost, quotes } from '../src/ticket.ts';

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
