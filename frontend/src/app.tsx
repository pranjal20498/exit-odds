import { lazy, Suspense, useState } from 'react';
import { ArrowDownRight, ArrowRight, Clock3, LockKeyhole, SlidersHorizontal } from 'lucide-react';
import { calculateFill, compareCost, dollars, quotes, scenarios, sellFloorCents, startingPosition, thresholdPercent } from './ticket';

const LiveTicket = lazy(() => import('./live-ticket'));

const preferred = [...quotes].sort((a, b) => compareCost(a) - compareCost(b) || b.keep - a.keep)[0];

export default function App() {
  const [keep, setKeep] = useState<number>(preferred.keep);
  const [book, setBook] = useState(0);
  const quote = quotes.find(item => item.keep === keep) ?? preferred;
  const scenario = scenarios[book];
  const result = calculateFill(keep, Math.min(keep, scenario.bids.reduce<number>((sum, size) => sum + size, 0)));
  const trim = startingPosition - keep;

  return (
    <>
      <header className="topbar">
        <div className="shell topbar-inner">
          <a href="/" className="wordmark"><i aria-hidden="true" className="brand-mark"><b /><b /><b /></i>Exit Odds</a>
          <nav aria-label="Workspace"><a href="/app#ticket" aria-current="page">Exit ticket</a><a href="#fill">Fill calculator</a><a href="#orders">Funded orders</a></nav>
          <span className="network"><span aria-hidden="true" />Phoenix Perpetuals</span>
        </div>
      </header>
      <main className="shell">
        <section className="heading" data-enter aria-labelledby="page-title">
          <div>
            <span className="market"><span className="sol-mark" aria-hidden="true">≋</span> SOL–PERP <span className="market-venue">/ PHOENIX</span></span>
            <h1 id="page-title">Plan a SOL exit.</h1>
            <p>Set a sell floor. A funded claim pays if your exact order fills under {thresholdPercent}%.</p>
          </div>
          <div className="reference"><span>Reference price</span><strong>{dollars(6000)}</strong><span>USD / SOL</span></div>
        </section>

        <div className="workspace grid gap-4">
          <section id="ticket" className="panel ticket" aria-labelledby="ticket-title">
            <div className="panel-head"><div><h2 id="ticket-title">Exit ticket</h2><p>Compare how much SOL to hold through the release.</p></div><span className="long">Long · {startingPosition} SOL</span></div>
            <div className="terms">
              <div><span>Sell floor</span><strong>{dollars(sellFloorCents)}</strong></div>
              <div><span>Order type</span><strong>Reduce-only IOC</strong></div>
              <div><span>Exit window</span><strong>30 seconds</strong></div>
            </div>
            <fieldset className="choices">
              <legend>Position through the release</legend>
              {quotes.map(item => (
                <label key={item.keep} className="choice">
                  <input type="radio" name="position" checked={keep === item.keep} onChange={() => setKeep(item.keep)} />
                  <span className="choice-copy"><strong>Keep {item.keep} SOL</strong><small>{item.keep === startingPosition ? 'Hold full position' : `Trim ${startingPosition - item.keep} SOL now`}</small></span>
                  <span className="choice-price"><strong>{item.maxTrimCents > 0 && 'Up to '}{dollars(compareCost(item))}</strong><small>{dollars(item.premiumCents)} claim{item.maxTrimCents > 0 && ` + up to ${dollars(item.maxTrimCents)} trim`}</small></span>
                </label>
              ))}
            </fieldset>
            <div className="ticket-summary">
              <div><span>Maximum spend</span><strong>{dollars(compareCost(quote))}</strong></div>
              <div><span>Maximum claim</span><strong>{dollars(keep * 100)}</strong></div>
            </div>
            <a className="primary" href="#orders">Open funded orders <ArrowRight size={17} aria-hidden="true" /></a>
            <p className="caption"><SlidersHorizontal size={14} aria-hidden="true" /> Use these prices to compare costs. Funded offers appear below.</p>
          </section>

          <section id="fill" className="panel fill" data-visual="fill-outcome" aria-labelledby="fill-title">
            <div className="panel-head"><div><h2 id="fill-title">Fill calculator</h2><p>Compare bid depth at the same sell floor.</p></div><ArrowDownRight className="fill-icon" size={24} aria-hidden="true" /></div>
            <fieldset className="books">
              <legend>Book depth</legend>
              {scenarios.map((item, index) => (
                <label key={item.label}><input type="radio" name="book" checked={book === index} onChange={() => setBook(index)} /><span>{item.label}</span></label>
              ))}
            </fieldset>
            <div className="meter-heading"><span>Fill at {dollars(sellFloorCents)}</span><span><strong>{result.filled}</strong> / {keep} SOL</span></div>
            <div className="meter" data-moment="fill-threshold" role="img" aria-label={`${result.filled} SOL filled out of ${keep}. Threshold: ${keep * thresholdPercent / 100} SOL.`}>
              <div className="lots" aria-hidden="true">{Array.from({ length: keep }, (_, i) => <i className={i < result.filled ? 'filled' : undefined} key={i} />)}</div>
              <div className="notch" aria-hidden="true" style={{ left: `${thresholdPercent}%` }}><span>{keep * thresholdPercent / 100} SOL</span></div>
            </div>
            <div className="scale"><span>0 SOL</span><span>{keep} SOL</span></div>
            <div className="result" aria-live="polite">
              <div><span>Still open</span><strong>{result.remaining} <small>SOL</small></strong></div>
              <div><span>Claim payout</span><strong className={result.pays ? 'pay' : undefined}>{dollars(result.payoutCents)}</strong></div>
            </div>
            <div className="fill-note"><LockKeyhole size={17} aria-hidden="true" /><p>A valid fill below {thresholdPercent}% pays the full claim. An expired order without a valid attempt pays {dollars(0)}.</p></div>
          </section>
        </div>

        <section className="sequence" aria-labelledby="sequence-title">
          <h2 id="sequence-title">Order sequence</h2>
          <div><LockKeyhole size={17} aria-hidden="true" /><p><strong>{trim > 0 ? `Trim ${trim} SOL and buy the claim` : 'Keep your position and buy the claim'}</strong><span>One signature locks the funded terms before the window.</span></p></div>
          <div><Clock3 size={18} aria-hidden="true" /><p><strong>Send your {keep}-SOL exit</strong><span>A second signature sends the IOC during the window.</span></p></div>
        </section>
        <Suspense fallback={<section id="orders" className="panel ticket live-panel" aria-busy="true"><h2>Funded orders</h2></section>}>
          <LiveTicket />
        </Suspense>
      </main>
    </>
  );
}
