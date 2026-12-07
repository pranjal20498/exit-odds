import { lazy, Suspense, useState } from 'react';
import { ArrowDown, Clock3, LockKeyhole } from 'lucide-react';
import FillBook from './fill-book';
import LiveDepth from './live-depth';
import { SiteHeader } from './site-header';
import { compareCost, dollars, quotes, sellFloorCents, startingPosition } from './ticket';

const LiveTicket = lazy(() => import('./live-ticket'));
const preferred = [...quotes].sort((a, b) => compareCost(a) - compareCost(b) || b.keep - a.keep)[0];

export default function App() {
  const [keep, setKeep] = useState<number>(preferred.keep);
  const [minimumKeep, setMinimumKeep] = useState('');
  const [floor, setFloor] = useState('59.88');
  const quote = quotes.find(item => item.keep === keep) ?? preferred;
  const trim = startingPosition - keep;

  return (
    <>
      <SiteHeader workspace />
      <main className="shell app-main" id="main" tabIndex={-1}>
        <section className="heading" data-enter aria-labelledby="page-title">
          <div>
            <p className="market">Phoenix SOL perpetuals</p>
            <h1 id="page-title">SOL exit ticket</h1>
            <p>Read live Phoenix depth, lock funded terms, and settle your exact exit.</p>
          </div>
        </section>

        <div className="workspace">
          <Suspense fallback={<section id="orders" className="panel ticket live-panel" aria-busy="true"><h2>Funded orders</h2></section>}>
            <LiveTicket floor={floor} minKeep={minimumKeep} setMinKeep={setMinimumKeep} />
          </Suspense>
          <LiveDepth floor={floor} setFloor={setFloor} />
        </div>

        <details className="example-fill" id="ticket">
          <summary>Compare the 100 and 70 SOL examples</summary>
          <section className="panel ticket" aria-labelledby="ticket-title">
            <div className="panel-head"><h2 id="ticket-title">Compare exit sizes</h2><span className="long">Example · {startingPosition} SOL long</span></div>
            <dl className="terms">
              <div><dt>Sell floor</dt><dd>{dollars(sellFloorCents)}</dd></div>
              <div><dt>Order type</dt><dd>Reduce-only IOC</dd></div>
              <div><dt>Exit window</dt><dd>30 seconds</dd></div>
            </dl>
            <fieldset className="choices">
              <legend>Position through the release</legend>
              {quotes.map(item => (
                <label key={item.keep} className="choice">
                  <input type="radio" name="position" checked={keep === item.keep} onChange={() => setKeep(item.keep)} />
                  <span className="choice-copy"><strong>Keep {item.keep} SOL</strong><small>{item.keep === startingPosition ? 'Hold full position' : `Trim ${startingPosition - item.keep} SOL`}</small></span>
                  <span className="choice-price"><strong>{item.maxTrimCents > 0 && 'Up to '}{dollars(compareCost(item))}</strong><small>{dollars(item.premiumCents)} premium{item.maxTrimCents > 0 && ` + up to ${dollars(item.maxTrimCents)} trim`}</small></span>
                </label>
              ))}
            </fieldset>
            <dl className="ticket-summary" aria-live="polite">
              <div><dt>Maximum spend</dt><dd>{dollars(compareCost(quote))}</dd></div>
              <div><dt>Maximum claim</dt><dd>{dollars(keep * 100)}</dd></div>
            </dl>
            <a className="primary" href="#orders" onClick={() => setMinimumKeep(String(keep))}>Find offers for {keep} SOL or more <ArrowDown size={17} aria-hidden="true" /></a>
          </section>
          <section className="sequence" aria-labelledby="sequence-title">
            <h2 id="sequence-title">Your two signatures</h2>
            <div><LockKeyhole size={18} aria-hidden="true" /><p><strong>{trim > 0 ? `Trim ${trim} SOL and buy the claim` : 'Keep your position and buy the claim'}</strong><span>Accept the funded terms before the window.</span></p></div>
            <div><Clock3 size={18} aria-hidden="true" /><p><strong>Send your {keep}-SOL exit</strong><span>Sign the IOC during the 30-second window.</span></p></div>
          </section>
        </details>
        <details className="example-fill" id="fill"><summary>Compare example fills</summary><FillBook keep={keep} preview /></details>
      </main>
    </>
  );
}
