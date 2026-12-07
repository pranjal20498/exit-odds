import { ArrowUpRight } from 'lucide-react';

export function Wordmark() {
  return <a href="/" className="wordmark"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>Exit Odds</a>;
}

export function SiteHeader({ workspace = false }: { workspace?: boolean }) {
  return <>
    <a className="skip-link" href="#main">Skip to content</a>
    <header className="topbar">
      <div className="shell topbar-inner">
        <Wordmark />
        {workspace ? <>
          <nav aria-label="Workspace">
            <a href="/app#ticket">Exit ticket</a><a href="/app#fill">Fill calculator</a><a href="/app#orders">Funded orders</a>
          </nav>
          <span className="market topbar-market">SOL–PERP</span>
        </> : <>
          <nav aria-label="Main">
            <a href="#how-it-works">How it works</a><a href="#claim-rules">Claim rules</a>
          </nav>
          <a className="primary topbar-action" href="/app">Open ticket <ArrowUpRight size={16} aria-hidden="true" /></a>
        </>}
      </div>
    </header>
  </>;
}
