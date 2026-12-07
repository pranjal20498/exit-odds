import { ArrowDown, ArrowRight, ArrowUpRight } from 'lucide-react';
import FillBook from './fill-book';
import { SiteHeader, Wordmark } from './site-header';
import './landing.css';

export default function Landing() {
  return (
    <>
      <SiteHeader />
      <main id="main" tabIndex={-1}>
        <section className="landing-hero" aria-labelledby="landing-title">
          <div className="shell hero-grid" data-enter>
            <div className="hero-copy">
              <p className="market">Phoenix SOL perpetuals</p>
              <h1 id="landing-title">A funded claim <em>on your SOL exit.</em></h1>
              <p>Set a sell floor for your SOL order. If the first valid attempt fills less than 80%, the claim pays.</p>
              <div className="hero-actions">
                <a className="primary" href="/app">Open exit ticket <ArrowUpRight aria-hidden="true" size={18} /></a>
                <a className="text-link" href="#how-it-works">Watch how it works <ArrowDown aria-hidden="true" size={16} /></a>
              </div>
            </div>
            <FillBook keep={70} preview />
          </div>
        </section>

        <section id="how-it-works" className="landing-film" aria-labelledby="how-title">
          <div className="shell">
            <h2 id="how-title">From 100 SOL to one exit.</h2>
            <div className="film-layout">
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
              <div className="film-notes">
                <h3>Keep 100 or trim to 70?</h3>
                <dl className="example-costs">
                  <div><dt>Keep 100 SOL</dt><dd>$35 premium</dd></div>
                  <div><dt>Keep 70 SOL</dt><dd>$21 + up to $8 to trim</dd></div>
                </dl>
                <details className="film-transcript">
                  <summary>Read the walkthrough</summary>
                  <p>A trader holds 100 SOL at a $60 reference price. They choose to trim 30 SOL and buy a claim on the remaining 70 SOL, for a maximum spend of $29.</p>
                  <p>In the 30-second window, the trader sends that 70-SOL order with a $59.88 sell floor. The claim pays only if fewer than 56 SOL fill.</p>
                  <p>A thin book fills 42 SOL, leaves 28 SOL open and pays $70. A deeper book fills 64 SOL, leaves 6 SOL open and pays $0.</p>
                </details>
              </div>
            </div>
          </div>
        </section>

        <section id="claim-rules" className="landing-rules" aria-labelledby="rules-title">
          <div className="shell">
            <h2 id="rules-title">How the claim settles.</h2>
            <div className="rules-layout">
              <div className="rules-copy">
                <p>A counterparty locks the payout before you buy the claim. Your actual Phoenix fill decides who receives it.</p>
                <ol className="landing-steps">
                  <li><strong>Lock the terms.</strong> One signature buys the claim and executes any initial trim.</li>
                  <li><strong>Send the exit.</strong> A second signature sends the reduce-only IOC at your agreed sell floor.</li>
                </ol>
                <a className="text-link" href="/app">Open exit ticket <ArrowRight aria-hidden="true" size={17} /></a>
              </div>
              <dl className="rule-list">
                <div><dt>Under 80%</dt><dd>The trader receives the full claim. A valid zero fill counts.</dd></div>
                <div><dt>80% or more</dt><dd>The trader receives $0 from the claim.</dd></div>
                <div><dt>No valid attempt</dt><dd>The claim expires and pays $0. A rejected transaction can be retried within the window.</dd></div>
              </dl>
            </div>
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <div className="shell footer-inner">
          <Wordmark />
          <a className="text-link" href="https://docs.phoenix.trade/" target="_blank" rel="noreferrer">Phoenix documentation <ArrowUpRight aria-hidden="true" size={15} /></a>
        </div>
      </footer>
    </>
  );
}
