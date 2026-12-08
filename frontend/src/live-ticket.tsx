import { getWallets } from '@wallet-standard/app';
import type { Wallet } from '@wallet-standard/base';
import { ArrowUpRight, RefreshCw, Wallet as WalletIcon } from 'lucide-react';
import { PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ATOMS_PER_USDC, WINDOW_SECONDS, fundInstructions, orderInstructions, parseDecimal,
  priceTicks, priceUsd, reclaimInstruction, type Offer, type Terms,
} from './chain/contract';
import { configuration, explorer, getVenue, isFunded, readOffers, settlementSignature, traderAddress, type Release, type Venue } from './chain/venue';
import { canSign, connect, signAndSend, watchWallet, type Session } from './chain/wallet';
import { browserTestWallet } from './chain/browser-test-wallet';
import { fundedTestQuotes, openTestPosition, testPosition, type TestPosition } from './chain/pilot-client';

type Book = Awaited<ReturnType<typeof readOffers>> & { venue: Venue };
const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const cash = (atoms: bigint) => `${numberFormat.format(Number(atoms) / 1e6)} USDC`;
const size = (lots: bigint, scale: bigint) => `${numberFormat.format(Number(lots) / Number(scale))} SOL`;
const time = (seconds: number) => new Date(seconds * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });
function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/custom program error: 0x3001\b/i.test(message)) {
    return 'The Phoenix mark price is stale. Refresh the quote after the price feed updates.';
  }
  return message.split(/\s*Logs:\s*\[/, 1)[0];
}

function localDate(iso: string) {
  const date = new Date(iso);
  return Number.isFinite(date.getTime())
    ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19)
    : '';
}

function shortKey(key: string) { return `${key.slice(0, 4)}…${key.slice(-4)}`; }

function onChainTerms(fields: FormData, venue: Venue): Terms {
  const value = (name: string) => String(fields.get(name) ?? '');
  const trader = new PublicKey(value('trader').trim());
  const index = Number(value('index'));
  const subaccount = Number(value('subaccount'));
  if (![index, subaccount].every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
    throw new Error('Enter Phoenix account indices between 0 and 255.');
  }
  const nonceText = value('nonce').trim();
  if (!/^[0-9]{1,39}$/.test(nonceText)) throw new Error('Enter the numeric intent ID shared by the trader.');
  const nonce = BigInt(nonceText);
  if (nonce === 0n || nonce >= 1n << 128n) throw new Error('Intent ID is out of range.');
  const expiry = new Date(value('expiry')).getTime() / 1000;
  const startsAt = new Date(value('starts')).getTime() / 1000;
  if (!Number.isInteger(expiry) || !Number.isInteger(startsAt) || expiry > startsAt) {
    throw new Error('Set a quote expiration at or before the start of the exit window.');
  }
  const initialLots = parseDecimal(value('initial'), venue.lotsPerSol.toString().length - 1);
  const exitLots = parseDecimal(value('keep'), 0) * venue.lotsPerSol;
  const premium = parseDecimal(value('premium'), 6);
  if (exitLots === 0n || initialLots < exitLots || exitLots > 100n * venue.lotsPerSol || premium > exitLots / venue.lotsPerSol * ATOMS_PER_USDC) {
    throw new Error('The requested size must fit the long position and the 100 SOL cap. The premium cannot exceed the claim.');
  }
  const trims = initialLots > exitLots;
  const trimLimitTicks = trims ? priceTicks(value('trim'), venue.lotsPerSol, venue.tickSize) : 0n;
  const referenceTicks = trims ? priceTicks(value('reference'), venue.lotsPerSol, venue.tickSize) : 0n;
  const maxTrimCost = trims ? parseDecimal(value('trimCost'), 6) : 0n;
  if (trims && referenceTicks > trimLimitTicks && (referenceTicks - trimLimitTicks) * (initialLots - exitLots) * venue.tickSize > maxTrimCost) {
    throw new Error('The trim floor exceeds the cost cap before fees.');
  }
  return {
    trader, traderAccount: traderAddress(venue, trader, index, subaccount), market: venue.book,
    nonce, startsAt, offerExpiresAt: expiry, initialLots, exitLots, lotsPerSol: venue.lotsPerSol,
    exitLimitTicks: priceTicks(value('floor'), venue.lotsPerSol, venue.tickSize),
    trimLimitTicks, referenceTicks, maxTrimCost, premium,
  };
}

export default function LiveTicket({ floor, minKeep, setMinKeep }: { floor: string; minKeep: string; setMinKeep: (value: string) => void }) {
  const [release, setRelease] = useState<Release | null>();
  const [setupError, setSetupError] = useState('');
  const [setupAttempt, setSetupAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    void configuration()
      .then(value => { if (current) setRelease(value); })
      .catch(error => { if (current) { setSetupError(errorText(error)); setRelease(null); } });
    return () => { current = false; };
  }, [setupAttempt]);
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [walletIndex, setWalletIndex] = useState(0);
  const [session, setSession] = useState<Session>();
  const [book, setBook] = useState<Book>();
  const [networkError, setNetworkError] = useState('');
  const [actionError, setActionError] = useState('');
  const [signature, setSignature] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'exits' | 'fund'>('exits');
  const [request, setRequest] = useState<Record<string, string> | null>(null);
  const [receiptLink, setReceiptLink] = useState('');
  const [requestError, setRequestError] = useState('');
  const [tick, setTick] = useState(0);
  const [position, setPosition] = useState<TestPosition>();
  const [openingSize, setOpeningSize] = useState('');
  const [exitStart, setExitStart] = useState('');
  const [pilotStatus, setPilotStatus] = useState('');
  const [positionError, setPositionError] = useState('');
  const requestId = useRef(0);
  const inFlight = useRef(false);
  const address = session?.account.address;

  useEffect(() => {
    const url = new URL(window.location.href);
    const params = url.searchParams;
    if (params.has('intent')) {
      const fields: Record<string, string> = {};
      for (const name of ['trader', 'index', 'subaccount', 'nonce', 'starts', 'expiry', 'initial', 'floor', 'reference']) {
        const value = params.get(name);
        if (value && value.length < 100) fields[name] = name === 'starts' || name === 'expiry' ? localDate(value) : value;
      }
      setRequest(fields);
      setMode('fund');
    }
    const registry = getWallets();
    const update = () => setWallets(registry.get().filter(canSign));
    update();
    const register = registry.on('register', update);
    const unregister = registry.on('unregister', update);
    return () => { register(); unregister(); };
  }, []);

  useEffect(() => {
    if (!session) return;
    return watchWallet(session, () => {
      setSession(undefined);
      setBook(undefined);
      setActionError('Wallet account changed. Connect the account you want to trade from.');
    });
  }, [session]);

  const refresh = useCallback(async () => {
    if (!release || !address) return;
    const id = ++requestId.current;
    try {
      const venue = await getVenue(release);
      const result = await readOffers(release, new PublicKey(address), venue);
      if (id === requestId.current) {
        setBook({ ...result, venue });
        setNetworkError('');
      }
    } catch (error) {
      if (id === requestId.current) setNetworkError(errorText(error));
    }
  }, [release, address]);

  useEffect(() => {
    void refresh();
    if (!release || !address) return;
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => { ++requestId.current; window.clearInterval(timer); };
  }, [release, address, refresh]);

  useEffect(() => {
    setPosition(undefined);
    setPositionError('');
    setPilotStatus('');
    if (!release?.testPilot || !address) return;
    let active = true;
    void testPosition(release, address).then(value => { if (active) setPosition(value); })
      .catch(error => { if (active) setPositionError(errorText(error)); });
    return () => { active = false; };
  }, [release, address]);

  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setActionError('');
    setSignature('');
    try { await action(); }
    catch (error) { setActionError(errorText(error)); }
    finally {
      setBusy(false);
      inFlight.current = false;
      void refresh();
    }
  }

  function submit(instructions: TransactionInstruction[]) {
    if (!release || !session) throw new Error('Connect your wallet first.');
    return signAndSend(release, session, instructions, setSignature);
  }

  function submitOffer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!release || !book || !address) return;
    const fields = new FormData(event.currentTarget);
    void perform(async () => {
      const terms = onChainTerms(fields, book.venue);
      if (terms.offerExpiresAt <= book.now) throw new Error('The quote expiration must be in the future.');
      const maker = new PublicKey(address);
      if (terms.trader.equals(maker)) throw new Error('A different wallet must fund this order.');
      await submit(fundInstructions(release.program, maker, release.mint, book.venue, terms));
    });
  }

  function createLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!address || !book) return;
    const fields = new FormData(event.currentTarget);
    setReceiptLink('');
    setRequestError('');
    const expiry = new Date(String(fields.get('expiry')));
    const start = new Date(String(fields.get('starts')));
    if (!(expiry.getTime() > book.now * 1000 && expiry.getTime() <= start.getTime())) {
      setRequestError('Choose a future quote expiration at or before the start of the exit window.');
      return;
    }
    try {
      priceTicks(String(fields.get('floor')), book.venue.lotsPerSol, book.venue.tickSize);
      const reference = String(fields.get('reference'));
      if (reference) priceTicks(reference, book.venue.lotsPerSol, book.venue.tickSize);
    } catch (error) {
      setRequestError(errorText(error));
      return;
    }
    const url = new URL('/app', window.location.origin);
    const random = crypto.getRandomValues(new Uint32Array(4));
    const nonce = random.reduce((value, word) => (value << 32n) | BigInt(word), 0n);
    url.hash = 'orders';
    url.searchParams.set('intent', 'sol');
    url.searchParams.set('trader', address);
    url.searchParams.set('nonce', String(nonce || 1n));
    for (const [key, value] of fields) {
      const text = String(value);
      url.searchParams.set(key, key === 'starts' || key === 'expiry' ? new Date(text).toISOString() : text);
    }
    setReceiptLink(url.toString());
  }

  if (!release) {
    return <section id="orders" className="panel ticket live-panel" aria-labelledby="orders-title">
      <h2 id="orders-title">Funded orders</h2>
      <p className="live-caption" role={setupError ? 'alert' : 'status'}>{release === undefined
        ? 'Checking the order network…' : setupError || 'Order placement is unavailable on this deployment.'}</p>
      {setupError && <button className="secondary" onClick={() => { setRelease(undefined); setSetupError(''); setSetupAttempt(setupAttempt + 1); }}>Retry network check</button>}
    </section>;
  }

  const liveBook = networkError ? undefined : book;
  const longLots = BigInt(position?.lots ?? '0');
  const wholeLong = position && longLots > 0n ? longLots / BigInt(position.lotsPerSol) : 0n;
  const maximumKeep = Math.min(Number(wholeLong), 100);
  const minimum = /^\d+$/.test(minKeep) ? BigInt(minKeep) : 0n;
  const groups = new Map<string, Offer[]>();
  const intentKey = (offer: Offer) => [offer.terms.traderAccount.toBase58(), offer.terms.nonce].join('/');
  const consumed = new Set(liveBook?.incoming
    .filter(offer => offer.state !== 'Offered' && offer.state !== 'Unclaimed').map(intentKey));
  for (const item of liveBook?.incoming ?? []) {
    const terms = item.terms;
    if (!liveBook || item.state !== 'Offered' || terms.offerExpiresAt <= liveBook.now || consumed.has(intentKey(item))) continue;
    if (terms.exitLots < minimum * terms.lotsPerSol) continue;
    const group = [terms.traderAccount.toBase58(), terms.nonce, terms.startsAt, terms.initialLots, terms.exitLimitTicks].join('/');
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }

  return (
    <section id="orders" className="panel ticket live-panel" aria-labelledby="orders-title">
      <div className="panel-head">
        <div><h2 id="orders-title">Funded orders</h2><p>{release.testPilot ? 'Open a test position, choose a funded quote, then send your Phoenix exit.' : 'Connect your Solana wallet to find, fund, or exercise a claim.'}</p></div>
        <span className="long">{release.chain === 'localnet' ? 'Isolated test network' : release.chain}</span>
      </div>
      <div className="wallet-controls">
        {session && address ? <>
          <span className="wallet-address" title={address}><WalletIcon size={16} aria-hidden="true" /> {session.wallet.name} · {shortKey(address)}</span>
          <button className="secondary" disabled={busy} onClick={() => { setSession(undefined); setBook(undefined); setActionError(''); setSignature(''); }}>Disconnect</button>
          <button className="secondary icon-button" disabled={busy} onClick={() => void refresh()} aria-label="Refresh funded orders"><RefreshCw size={16} /></button>
        </> : wallets.length ? <>
          <div className="wallet-select">
            <label htmlFor="signing-wallet">Wallet</label>
            <select id="signing-wallet" value={walletIndex} onChange={event => setWalletIndex(Number(event.target.value))}>
              {wallets.map((wallet, index) => <option key={`${wallet.name}-${index}`} value={index}>{wallet.name}</option>)}
            </select>
          </div>
          <button className="secondary" disabled={busy} onClick={() => void perform(async () => setSession(await connect(wallets[walletIndex] ?? wallets[0])))}>Connect wallet</button>
        </> : !release.testPilot && <p className="live-caption">Open this page with a Solana Wallet Standard extension to connect.</p>}
        {!session && release.testPilot && <button className="primary" disabled={busy} onClick={() => void perform(async () => setSession(await browserTestWallet()))}>Open browser test wallet</button>}
      </div>
      {!session && release.testPilot && <p className="live-caption">This wallet stays in this browser and uses test SOL and test USDC.</p>}
      {networkError && address && <p className="feedback" role="alert">{networkError}</p>}
      {actionError && <p className="feedback" role="alert">{actionError}</p>}
      {signature && <p className="feedback" role="status">{busy ? 'Awaiting confirmation' : actionError ? 'Transaction submitted' : 'Transaction confirmed'} <a href={explorer(release, 'tx', signature)} target="_blank" rel="noreferrer">View transaction <ArrowUpRight size={14} aria-hidden="true" /></a></p>}
      {address && !networkError && !liveBook && <p role="status" className="live-caption">Reading Phoenix and funded offers…</p>}
      {address && liveBook && <>
        <div className="live-tabs" aria-label="Order role">
          <button type="button" className="secondary" aria-pressed={mode === 'exits'} onClick={() => setMode('exits')}>My exits</button>
          <button type="button" className="secondary" aria-pressed={mode === 'fund'} onClick={() => setMode('fund')}>Fund a quote</button>
        </div>
        {mode === 'exits' ? <>
          {release.testPilot && session && <section className="test-position" aria-label="Phoenix test position">
            <h3>{longLots > 0n && position ? `${size(longLots, BigInt(position.lotsPerSol))} long on Phoenix` : position ? 'Open a Phoenix test position' : 'Checking your Phoenix position'}</h3>
            {positionError && <p role="alert" className="feedback">{positionError}</p>}
            {position && longLots === 0n && <>
              <p className="live-caption">The test faucet sponsors Phoenix registration and collateral.</p>
              <form className="market-ticket-fields" onSubmit={event => {
                event.preventDefault();
                void perform(async () => {
                  const amount = parseDecimal(openingSize, 0);
                  if (amount < 1n || amount > 100n) throw new Error('Choose a test long from 1 to 100 whole SOL.');
                  try { await openTestPosition(release, session, amount, setPilotStatus); }
                  finally { setPilotStatus(''); }
                  setPosition(await testPosition(release, address));
                });
              }}>
                <label>Opening position (SOL)<input type="number" min="1" max="100" step="1" required value={openingSize} onChange={event => setOpeningSize(event.target.value)} /></label>
                <button className="primary" type="submit" disabled={busy}>Fund and open test position</button>
              </form>
            </>}
            {position && maximumKeep > 0 && <>
              <p className="live-caption">Your <a className="text-link" href="#book">sell floor</a>{floor ? ` is $${floor}` : ' sets the IOC limit'}. The test desk prices claims from current visible bids.</p>
              <form className="market-ticket-fields" onSubmit={event => {
                event.preventDefault();
                void perform(async () => {
                  setPilotStatus('');
                  const floorAtoms = parseDecimal(floor, 6);
                  if (floorAtoms <= 0n) throw new Error('Enter a positive sell floor in the live book.');
                  const minimum = minKeep ? parseDecimal(minKeep, 0) : BigInt(maximumKeep);
                  const startsAt = exitStart ? new Date(exitStart).getTime() / 1000 : null;
                  if (startsAt !== null && !Number.isSafeInteger(startsAt)) throw new Error('Choose a valid exit window.');
                  const result = await fundedTestQuotes(release, session, floorAtoms, minimum, startsAt);
                  if (!result.requestedAvailable) {
                    setPilotStatus(result.signatures.length
                      ? 'The selected trim lacks executable bid depth or a current mark. Review the larger funded size below.'
                      : 'The selected trim lacks executable bid depth or a current mark. Choose a larger keep size or check the book again.');
                  } else setPilotStatus(result.signatures.length ? 'Test quotes funded. Choose the terms below.' : 'Your funded terms are available below.');
                });
              }}>
                <label>Minimum to keep (SOL)<input type="number" min="1" max={maximumKeep} step="1" placeholder={String(maximumKeep)} value={minKeep} onChange={event => setMinKeep(event.target.value)} /></label>
                <label>Exit window start (optional)<input type="datetime-local" step="1" value={exitStart} onChange={event => setExitStart(event.target.value)} /></label>
                <span className="live-caption">Leave the time blank for the next 30-second window.</span>
                <button className="primary" type="submit" disabled={busy}>Get funded quotes</button>
              </form>
            </>}
            {position && longLots !== 0n && maximumKeep === 0 && <p className="live-caption">The funded claim requires at least 1 whole SOL long.</p>}
            {positionError && <button className="secondary" disabled={busy} onClick={() => void perform(async () => {
                setPosition(await testPosition(release, address));
                setPositionError('');
            })}>Retry position check</button>}
            {pilotStatus && <p role="status" className="live-caption">{pilotStatus}</p>}
          </section>}
          {!release.testPilot && <label className="minimum">Minimum to keep (SOL) <input type="number" min="1" max="100" step="1" placeholder="Any size" value={minKeep} onChange={event => setMinKeep(event.target.value)} /></label>}
          {groups.size === 0 && <p className="live-caption">No funded quote for your selected size.</p>}
          {[...groups.entries()].map(([group, items]) => {
            const sorted = [...items].sort((a, b) => {
              const difference = a.terms.premium + a.terms.maxTrimCost - b.terms.premium - b.terms.maxTrimCost;
              return difference === 0n ? Number(b.terms.exitLots - a.terms.exitLots) : difference < 0n ? -1 : 1;
            });
            return <div className="offer-group" key={group}>
              <h3>Lock a quote within {items[0].terms.offerExpiresAt - liveBook.now}s</h3>
              {sorted.map((offer, index) => <OfferRow key={offer.address.toBase58()} offer={offer} release={release} venue={liveBook.venue} best={index === 0}
                action="Lock funded terms" disabled={busy} onAction={() => void perform(async () => {
                  setPilotStatus('');
                  if (!await isFunded(release, offer)) throw new Error('This quote no longer has enough funds.');
                  await submit(orderInstructions(release.program, offer, liveBook.venue, 'accept'));
                if (release.testPilot) setPosition(await testPosition(release, address));
                })} />)}
            </div>;
          })}
          {liveBook.incoming.filter(offer => offer.state !== 'Offered' && offer.state !== 'Unclaimed').map(offer => {
            const inWindow = liveBook.now >= offer.terms.startsAt && liveBook.now < offer.terms.startsAt + WINDOW_SECONDS;
            const pending = offer.state === 'Accepted';
            const expired = pending && liveBook.now >= offer.terms.startsAt + WINDOW_SECONDS;
            return <OfferRow key={offer.address.toBase58()} offer={offer} release={release} venue={liveBook.venue}
              action={pending && !expired ? `Send my ${size(offer.terms.exitLots, offer.terms.lotsPerSol).replace(' SOL', '')}-SOL exit` : undefined}
              disabled={busy || !inWindow} expired={expired} onAction={() => void perform(async () => {
                await submit(orderInstructions(release.program, offer, liveBook.venue, 'exercise'));
                if (release.testPilot) {
                  setMinKeep('');
                  setExitStart('');
                  try {
                    setPosition(await testPosition(release, address));
                    setPositionError('');
                  } catch (error) {
                    setPositionError(errorText(error));
                  }
                }
              })} timing={pending && !expired ? inWindow
                ? `Send your exit within ${offer.terms.startsAt + WINDOW_SECONDS - liveBook.now}s`
                : `Exit window opens in ${offer.terms.startsAt - liveBook.now}s` : undefined} />;
          })}
          <details className="quote-form">
            <summary>Share a quote request with another wallet</summary>
            <form onSubmit={createLink}>
              <NativeFields />
              <button className="secondary" type="submit">Create quote request link</button>
            </form>
            {requestError && <p className="feedback" role="alert">{requestError}</p>}
            {receiptLink && <label className="share-link">Quote request link <input type="url" readOnly value={receiptLink} onFocus={event => event.currentTarget.select()} /></label>}
          </details>
        </> : <>
          <form className="quote-form" onSubmit={submitOffer} key={tick}>
            <NativeFields values={request ?? undefined} fund />
            <label>Keep (SOL)<input name="keep" inputMode="numeric" type="number" min="1" max="100" step="1" required /></label>
            <label>Claim premium (USDC)<input name="premium" inputMode="decimal" required /></label>
            <label>Trim sell floor (USD)<input name="trim" inputMode="decimal" /></label>
            <label>Maximum trim cost (USDC)<input name="trimCost" inputMode="decimal" /></label>
            <button className="primary" disabled={busy} type="submit">Fund exact order</button>
            <button className="secondary" disabled={busy} type="button" onClick={() => { setTick(tick + 1); setRequest(null); }}>Clear form</button>
          </form>
          {liveBook.outgoing.map(offer => {
            const reclaimable = (offer.state === 'Offered' && liveBook.now >= offer.terms.offerExpiresAt)
              || (offer.state === 'Accepted' && liveBook.now >= offer.terms.startsAt + WINDOW_SECONDS);
            return <OfferRow key={offer.address.toBase58()} offer={offer} release={release} venue={liveBook.venue}
              action={reclaimable ? 'Return locked USDC' : undefined} disabled={busy}
              expired={offer.state === 'Accepted' && liveBook.now >= offer.terms.startsAt + WINDOW_SECONDS}
              onAction={() => void perform(async () => { await submit([reclaimInstruction(release.program, offer)]); })} />;
          })}
        </>}
      </>}
    </section>
  );
}

function NativeFields({ values, fund }: { values?: Record<string, string>; fund?: boolean }) {
  return <>
    {fund && <><label>Trader wallet<input name="trader" defaultValue={values?.trader} required autoComplete="off" /></label>
      <label>Intent ID<input name="nonce" defaultValue={values?.nonce} inputMode="numeric" required /></label></>}
    <label>Account index<input name="index" defaultValue={values?.index ?? '0'} type="number" min="0" max="255" required /></label>
    <label>Subaccount index<input name="subaccount" defaultValue={values?.subaccount ?? '0'} type="number" min="0" max="255" required /></label>
    <label>Current long (SOL)<input name="initial" defaultValue={values?.initial} type="number" min="1" step="any" required /></label>
    <label>Exit sell floor (USD)<input name="floor" defaultValue={values?.floor} inputMode="decimal" required /></label>
    <label>Trim reference (USD)<input name="reference" defaultValue={values?.reference} inputMode="decimal" /></label>
    <label>Quote expires at (local time)<input name="expiry" defaultValue={values?.expiry} type="datetime-local" step="1" required /></label>
    <label>Exit window starts (local time)<input name="starts" defaultValue={values?.starts} type="datetime-local" step="1" required /></label>
  </>;
}

function OfferRow({ offer, release, venue, best, action, disabled, expired, timing, onAction }: {
  offer: Offer; release: Release; venue: Venue; best?: boolean; action?: string; disabled?: boolean; expired?: boolean; timing?: string; onAction: () => void;
}) {
  const terms = offer.terms;
  const limit = (ticks: bigint) => `$${numberFormat.format(priceUsd(ticks, venue.lotsPerSol, venue.tickSize))}`;
  const settled = offer.state === 'Filled' || offer.state === 'Underfilled';
  const resolved = settled || offer.state === 'Expired' || offer.state === 'Unclaimed';
  const [receipt, setReceipt] = useState('');
  const [lookup, setLookup] = useState('');
  async function findReceipt() {
    setLookup('Looking up the confirmed transaction…');
    try {
      const signature = await settlementSignature(release, offer);
      if (signature) { setReceipt(signature); setLookup(''); }
      else setLookup('Transaction history is unavailable. The on-chain record still shows the outcome.');
    } catch {
      setLookup('Could not read transaction history. Try again.');
    }
  }
  const payout = offer.state === 'Underfilled' ? terms.exitLots / terms.lotsPerSol * ATOMS_PER_USDC : 0n;
  const fill = Number(offer.fillLots) / Number(terms.exitLots);
  return <article className="offer-row">
    <div className="panel-head">
      <div><h3>{settled ? `${size(offer.fillLots, terms.lotsPerSol)} filled` : `Keep ${size(terms.exitLots, terms.lotsPerSol)}`}</h3>
        <p>{best ? 'Lowest maximum spend · ' : ''}{expired ? 'Window closed' : offer.state}{settled && ` · ${cash(payout)} paid to trader`}</p></div>
      <a className="secondary" href={explorer(release, 'address', offer.address.toBase58())} target="_blank" rel="noreferrer">On-chain record <ArrowUpRight size={14} aria-hidden="true" /></a>
    </div>
    <dl className="offer-details">
      <div><dt>Exit floor</dt><dd>{limit(terms.exitLimitTicks)}</dd></div>
      <div><dt>Premium</dt><dd>{cash(terms.premium)}</dd></div>
      <div><dt>Max trim cost</dt><dd>{cash(terms.maxTrimCost)}</dd></div>
      <div><dt>Maximum spend</dt><dd>{cash(terms.premium + terms.maxTrimCost)}</dd></div>
      <div><dt>Claim if fill is below 80%</dt><dd>{cash(terms.exitLots / terms.lotsPerSol * ATOMS_PER_USDC)}</dd></div>
      <div><dt>Window</dt><dd>{time(terms.startsAt)} · {WINDOW_SECONDS}s</dd></div>
      <div><dt>Phoenix account</dt><dd title={terms.traderAccount.toBase58()}>{shortKey(terms.traderAccount.toBase58())}</dd></div>
      {terms.trimLimitTicks > 0n && <>
        <div><dt>Trim floor</dt><dd>{limit(terms.trimLimitTicks)}</dd></div>
        <div><dt>Trim reference</dt><dd>{limit(terms.referenceTicks)}</dd></div>
      </>}
    </dl>
    {settled && <div className="live-fill">
      <div className="live-fill-bar" role="img" aria-label={`${size(offer.fillLots, terms.lotsPerSol)} filled. 80% payout threshold.`}>
        <span style={{ width: `${fill * 100}%` }} /><i aria-hidden="true" />
      </div>
      <strong>{size(terms.exitLots - offer.fillLots, terms.lotsPerSol)} still open</strong>
    </div>}
    {timing && <p className="live-caption">{timing}</p>}
    {resolved && <div className="wallet-controls">
      {receipt
        ? <a className="secondary" href={explorer(release, 'tx', receipt)} target="_blank" rel="noreferrer">View settlement transaction <ArrowUpRight size={14} aria-hidden="true" /></a>
        : <button className="secondary" type="button" onClick={() => void findReceipt()}>Find settlement transaction</button>}
      {lookup && <span className="live-caption" role="status">{lookup}</span>}
    </div>}
    {action && <button className="primary" disabled={disabled} onClick={onAction}>{action}</button>}
  </article>;
}
