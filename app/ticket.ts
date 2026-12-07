export const thresholdPercent = 80;
export const startingPosition = 100;
export const sellFloorCents = 5988;

export const quotes = [
  { keep: 100, premiumCents: 3500, maxTrimCents: 0 },
  { keep: 70, premiumCents: 2100, maxTrimCents: 800 },
] as const;

export const scenarios = [
  { label: 'Thin book', bids: [12, 18, 12] },
  { label: 'Deep book', bids: [22, 24, 18] },
  { label: 'No bids', bids: [0, 0, 0] },
] as const;

export function compareCost(quote: (typeof quotes)[number]) {
  return quote.premiumCents + quote.maxTrimCents;
}

export function calculateFill(size: number, filled: number) {
  if (!Number.isSafeInteger(size) || !Number.isSafeInteger(filled) || size < 1 || size > 100 || filled < 0 || filled > size) {
    throw new RangeError('Fill is outside the order size.');
  }
  const pays = filled * 100 < size * thresholdPercent;
  return { filled, remaining: size - filled, payoutCents: pays ? size * 100 : 0, pays };
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0 });
export const dollars = (cents: number) => usd.format(cents / 100);
