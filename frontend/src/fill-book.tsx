import { useId, useState } from 'react';
import { calculateFill, dollars, scenarios, sellFloorCents, thresholdPercent } from './ticket';

export default function FillBook({ keep, preview = false }: { keep: number; preview?: boolean }) {
  const title = useId();
  const group = useId();
  const [book, setBook] = useState(0);
  const result = calculateFill(keep, Math.min(keep, scenarios[book].bids.reduce<number>((sum, size) => sum + size, 0)));
  const threshold = keep * thresholdPercent / 100;

  return <section id={preview ? undefined : 'fill'} className="panel fill" aria-labelledby={title} data-visual="fill-outcome" data-moment="fill-threshold">
    <div className="book-header">
      <h2 id={title}>{preview ? `${keep} SOL exit` : 'Fill calculator'}</h2>
      <span className="book-market">{preview ? 'Example · SOL–PERP' : 'SOL–PERP'}</span>
    </div>
    <div className="book-parameters"><span>Sell floor <strong>{dollars(sellFloorCents)}</strong></span><span>Payout threshold <strong>{threshold} SOL</strong></span></div>
    <fieldset className="books">
      <legend>Book depth</legend>
      {scenarios.map((item, index) => (
        <label key={item.label}>
          <input type="radio" name={group} checked={book === index} onChange={() => setBook(index)} />
          <span>{item.label}</span>
        </label>
      ))}
    </fieldset>
    <div className="meter-heading"><span>Filled</span><span><strong>{result.filled}</strong> / {keep} SOL</span></div>
    <div className="meter" role="img" aria-label={`${result.filled} of ${keep} SOL filled. Payout threshold ${threshold} SOL.`}>
      <div className="meter-fill" style={{ width: `${100 * result.filled / keep}%` }} />
      <div className="meter-grid" aria-hidden="true" style={{ backgroundSize: `${100 / keep}% 100%` }} />
      <div className="notch" aria-hidden="true" style={{ left: `${thresholdPercent}%` }}><span>{threshold} SOL</span></div>
    </div>
    <div className="scale" aria-hidden="true"><span>0 SOL</span><span>{keep} SOL</span></div>
    <dl className="result" aria-live="polite" aria-atomic="true">
      <div><dt>Still open</dt><dd>{result.remaining} <small>SOL</small></dd></div>
      <div><dt>Claim payout</dt><dd className={result.pays ? 'pay' : undefined}>{dollars(result.payoutCents)}</dd></div>
    </dl>
  </section>;
}
