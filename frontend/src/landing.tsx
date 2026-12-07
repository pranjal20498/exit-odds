import { ArrowDown, ArrowRight, Clock3, LockKeyhole, ReceiptText } from 'lucide-react';
import './landing.css';

const steps = [
  { title: 'Choose what to keep', detail: 'Compare funded claims on different exit sizes. Sign once to buy the claim and execute any initial trim together.', Icon: LockKeyhole },
  { title: 'Send your exit', detail: 'During the 30-second window, sign the reduce-only immediate-or-cancel order with your agreed size and sell floor.', Icon: Clock3 },
  { title: 'Read the result', detail: 'The first valid Phoenix attempt settles the claim. Any SOL the order leaves unfilled stays open in your position.', Icon: ReceiptText },
];

export default function Landing() {
  return (
    <>
      <header className="landing-header">
        <div className="shell landing-nav">
          <a href="/" className="wordmark"><i aria-hidden="true" className="brand-mark"><b /><b /><b /></i>Exit Odds</a>
          <nav aria-label="Main"><a href="#how-it-works">How it works</a><a href="#claim-rules">Claim rules</a></nav>
          <a className="landing-button dark-button" href="/app">Open ticket <ArrowRight aria-hidden="true" size={16} /></a>
        </div>
      </header>
      <main>
        <section className="landing-hero" aria-labelledby="landing-title">
          <div className="shell hero-grid" data-enter>
            <div className="hero-copy">
              <span className="market"><span className="sol-mark" aria-hidden="true">≋</span> PHOENIX SOL PERPETUALS</span>
              <h1 id="landing-title">Get paid if your<br className="hero-break" /> SOL exit underfills.</h1>
              <p>Set a sell floor and buy a funded claim on that exact order. If it fills under 80%, the claim pays cash.</p>
              <div className="hero-actions">
                <a className="landing-button dark-button" href="/app">Open exit ticket <ArrowRight aria-hidden="true" size={17} /></a>
                <a className="landing-button light-button" href="#how-it-works">See how it works <ArrowDown aria-hidden="true" size={16} /></a>
              </div>
            </div>
            <div className="hero-receipt" data-visual="order-receipt" aria-label="Illustrative order receipt">
              <div className="receipt-head">
                <span>SOL–PERP</span>
                <span>Example fill</span>
              </div>
              <div className="receipt-order">
                <div><span>Order size</span><strong>70 <small>SOL</small></strong></div>
                <div><span>Sell floor</span><strong>$59.88</strong></div>
              </div>
              <div className="receipt-meter" role="img" aria-label="42 of 70 SOL filled, below the 56-SOL payout threshold">
                <div aria-hidden="true" className="receipt-notice">56 SOL threshold</div>
                <div aria-hidden="true" className="receipt-bars">{Array.from({ length: 70 }, (_, index) => <i key={index} className={index < 42 ? 'is-filled' : undefined} />)}</div>
                <i aria-hidden="true" className="receipt-notch" />
              </div>
              <div className="receipt-stats">
                <div><span>Filled</span><strong>42 <small>SOL</small></strong></div>
                <div><span>Still open</span><strong>28 <small>SOL</small></strong></div>
                <div><span>Claim payout</span><strong className="receipt-cash">$70</strong></div>
              </div>
            </div>
          </div>
        </section>

        <section id="how-it-works" className="landing-film" aria-labelledby="how-title">
          <div className="shell">
            <div className="landing-section-head">
              <h2 id="how-title">From 100 SOL to one exit.</h2>
              <p>See why a trader trims 30 SOL before the release and what happens when their 70-SOL exit hits the book.</p>
            </div>
            <video
              className="explainer"
              controls
              playsInline
              preload="none"
              poster="/media/exit-odds-poster.jpg"
              aria-label="Animated walkthrough of the Exit Odds order and claim"
            >
              <source src="/media/how-exit-odds-works.webm" type="video/webm" />
              <source src="/media/how-exit-odds-works.mp4" type="video/mp4" />
              <a href="/media/how-exit-odds-works.mp4">Download the explainer video</a>
            </video>
            <details className="film-transcript">
              <summary>Read the walkthrough</summary>
              <p>A trader holds 100 SOL at a $60 reference price. Keeping all 100 costs a $35 claim premium. Keeping 70 costs a $21 premium and up to $8 to trim 30 SOL, for a maximum of $29.</p>
              <p>The trader first signs to trim and buy the funded claim together. During the 30-second exit window, they sign again to send the exact 70-SOL order with a $59.88 floor.</p>
              <p>A thin book fills 42 SOL, leaves 28 SOL open and pays $70. A deeper book fills 64 SOL, leaves 6 SOL open and pays $0. The claim pays only when the first valid attempt fills fewer than 56 SOL.</p>
            </details>
          </div>
        </section>

        <section id="claim-rules" className="landing-rules" aria-labelledby="rules-title">
          <div className="shell">
            <div className="landing-section-head">
              <h2 id="rules-title">How the claim settles.</h2>
              <p>A counterparty funds the claim before you buy it. Your Phoenix fill decides who receives the locked cash.</p>
            </div>
            <ol className="landing-steps">
              {steps.map(({ title, detail, Icon }) => <li key={title}>
                <Icon aria-hidden="true" size={24} />
                <h3>{title}</h3><p>{detail}</p>
              </li>)}
            </ol>
            <dl className="rule-list">
              <div><dt>Fills under 80%</dt><dd>Receives the full claim. A valid zero fill counts.</dd></div>
              <div><dt>Fills 80% or more</dt><dd>Receives $0 from the claim.</dd></div>
              <div><dt>No valid attempt</dt><dd>Receives $0 after expiry. A rejected transaction can be retried while the window is open.</dd></div>
            </dl>
            <a className="landing-button dark-button" href="/app">Open exit ticket <ArrowRight aria-hidden="true" size={17} /></a>
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <div className="shell landing-nav">
          <a href="/" className="wordmark">Exit Odds</a>
          <a href="https://docs.phoenix.trade/" target="_blank" rel="noreferrer">Phoenix documentation <ArrowRight aria-hidden="true" size={14} /></a>
        </div>
      </footer>
    </>
  );
}
