import { useEffect, useState } from 'react';
import { parseDecimal } from './chain/contract';
import { configuration } from './chain/venue';

type Level = { price: string; lots: string };
type Depth = { slot: number; observedAt: number; lotsPerSol: string; eligibleLots: string; bids: Level[]; asks: Level[] };

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });

export default function LiveDepth({ floor, setFloor }: { floor?: string; setFloor: (value: string) => void }) {
  const [depth, setDepth] = useState<Depth | null>(null);
  const [status, setStatus] = useState('Connecting to Phoenix…');
  useEffect(() => {
    let floorAtoms: bigint;
    try {
      floorAtoms = floor ? parseDecimal(floor, 6) : 1n;
      if (floorAtoms < 1n || floorAtoms >= 10n ** 16n) throw new Error();
    } catch {
      setDepth(null);
      setStatus('Enter a positive sell floor.');
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let url: string | undefined;
    setDepth(null);
    setStatus('Reading the Phoenix order book…');
    async function refresh() {
      try {
        url ??= (await configuration())?.connection.rpcEndpoint;
        if (!url) throw new Error();
        const response = await fetch(url, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'exitOddsOrderBook', params: [floorAtoms.toString()] }),
        });
        const body = await response.json();
        if (!response.ok || !body.result) throw new Error();
        if (active) {
          setDepth(body.result);
          setStatus('');
          if (floor === undefined && body.result.bids[0]) setFloor(String(Number(body.result.bids[0].price) / 1e6));
        }
      } catch {
        if (active) { setStatus('Live depth is temporarily unavailable. Retrying…'); setDepth(null); }
      } finally {
        if (active) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [floor, setFloor]);

  const lots = (value: string) => quantity.format(Number(value) / Number(depth?.lotsPerSol ?? 1));
  function table(title: string, levels: Level[]) {
    return <table className="depth-side"><caption>{title}</caption><thead><tr><th scope="col">Price (USD)</th><th scope="col">Size (SOL)</th></tr></thead>
      <tbody>{levels.length ? levels.map(level => <tr key={level.price}><td>{dollars.format(Number(level.price) / 1e6)}</td><td>{lots(level.lots)}</td></tr>) : <tr><td colSpan={2}>No resting orders</td></tr>}</tbody></table>;
  }

  return <section id="book" className="panel fill live-depth" aria-labelledby="live-depth-title">
    <div className="book-header"><h2 id="live-depth-title">Phoenix order book</h2><span className="book-market">SOL–PERP</span></div>
    <label className="depth-floor">Sell floor <input inputMode="decimal" value={floor ?? ''} onChange={event => setFloor(event.target.value)} aria-label="Sell floor (USD)" /></label>
    {status && <p className="depth-status" role="status">{status}</p>}
    {depth && <>
      <div className="depth-grids">{table('Bids · Sell into these', depth.bids)}{table('Asks', depth.asks)}</div>
      <dl className="result"><div><dt>Visible bids at or above floor</dt><dd className="pay">{floor ? <>{lots(depth.eligibleLots)} <small>SOL</small></> : 'Set a floor'}</dd></div>
        <div><dt>Confirmed slot</dt><dd className="depth-slot">{depth.slot.toLocaleString()}</dd></div></dl>
      <p className="depth-status">Resting orders can change before your IOC reaches Phoenix. The confirmed fill settles the claim.</p>
    </>}
  </section>;
}
