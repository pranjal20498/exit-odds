import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { PublicKey } from '@solana/web3.js';
import { ATOMS_PER_USDC, decodeOffer, priceUsd, type Offer } from './chain/contract';
import { configuration, getVenue } from './chain/venue';
import { SiteHeader } from './site-header';

type TokenChange = { account: string; delta: bigint };
type RecordDetails =
  | { kind: 'tx'; slot: number; status: string; fee: number; changes: TokenChange[] }
  | { kind: 'address'; offer: Offer; floor: number };
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 });
const cash = (atoms: bigint) => `${number.format(Number(atoms) / 1e6)} USDC`;
const size = (lots: bigint, scale: bigint) => `${number.format(Number(lots) / Number(scale))} SOL`;

async function readRecord(kind: string | null, id: string): Promise<RecordDetails> {
  if (kind !== 'tx' && kind !== 'address') throw new Error('Choose a transaction or offer record.');
  const length = kind === 'tx' ? '{64,88}' : '{32,44}';
  if (!new RegExp(`^[1-9A-HJ-NP-Za-km-z]${length}$`).test(id)) throw new Error('The record identifier is invalid.');
  const release = await configuration();
  if (!release) throw new Error('The order network is unavailable.');
  if (kind === 'address') {
    const address = new PublicKey(id);
    const account = await release.connection.getAccountInfo(address);
    if (!account?.owner.equals(release.program)) throw new Error('This Exit Odds offer could not be found.');
    const offer = decodeOffer(address, account.data);
    const venue = await getVenue(release);
    return { kind, offer, floor: priceUsd(offer.terms.exitLimitTicks, venue.lotsPerSol, venue.tickSize) };
  }

  const transaction = await release.connection.getTransaction(id, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  const meta = transaction?.meta;
  if (!transaction || !meta) throw new Error('This transaction is pending or unavailable. Try again shortly.');
  const message = transaction.transaction.message;
  const keys = message.getAccountKeys({ accountKeysFromLookups: meta.loadedAddresses });
  if (!message.compiledInstructions.some(ix => keys.get(ix.programIdIndex)?.equals(release.program))) {
    throw new Error('This transaction does not include an Exit Odds order.');
  }

  const mint = release.mint.toBase58();
  const deltas = new Map<number, bigint>();
  for (const balance of meta.preTokenBalances ?? []) {
    if (balance.mint === mint) deltas.set(balance.accountIndex, -BigInt(balance.uiTokenAmount.amount));
  }
  for (const balance of meta.postTokenBalances ?? []) {
    if (balance.mint === mint) {
      deltas.set(balance.accountIndex, (deltas.get(balance.accountIndex) ?? 0n) + BigInt(balance.uiTokenAmount.amount));
    }
  }
  const changes = [...deltas].filter(([, delta]) => delta !== 0n).map(([index, delta]) => ({
    account: keys.get(index)?.toBase58() ?? `Account ${index}`,
    delta,
  }));
  return { kind, slot: transaction.slot, fee: meta.fee, status: meta.err ? 'Rejected' : 'Confirmed', changes };
}

export default function RecordPage({ kind, id }: { kind: string | null; id: string }) {
  const [attempt, setAttempt] = useState(0);
  const [record, setRecord] = useState<RecordDetails>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void readRecord(kind, id).then(data => {
      if (active) setRecord(data);
    }).catch(reason => {
      if (active) setError(reason instanceof Error ? reason.message : 'The record could not be read.');
    });
    return () => { active = false; };
  }, [attempt, kind, id]);
  const offer = record?.kind === 'address' ? record.offer : undefined;

  return <>
    <SiteHeader workspace />
    <main className="shell app-main record-main" id="main" tabIndex={-1}>
      <div className="heading" data-enter>
        <div><p className="market">Exit Odds · On-chain record</p><h1>{kind === 'address' ? 'Funded offer' : 'Transaction receipt'}</h1></div>
      </div>
      <a className="text-link record-back" href="/app#orders"><ArrowLeft size={16} aria-hidden="true" /> Back to funded orders</a>
      <section className="panel ticket record-panel" aria-label="On-chain details">
        <dl className="record-id"><dt>{kind === 'address' ? 'Offer address' : 'Transaction signature'}</dt><dd><code>{id}</code></dd></dl>
        {error && <>
          <p className="feedback" role="alert">{error}</p>
          <button className="secondary record-retry" onClick={() => { setError(''); setAttempt(attempt + 1); }}>Retry record lookup</button>
        </>}
        {!record && !error && <p className="live-caption" role="status">Reading the order network…</p>}
        {record?.kind === 'tx' && <>
          <dl className="offer-details">
            <div><dt>Status</dt><dd>{record.status}</dd></div>
            <div><dt>Slot</dt><dd>{number.format(record.slot)}</dd></div>
            <div><dt>Network fee</dt><dd>{number.format(record.fee / 1e9)} SOL</dd></div>
          </dl>
          {record.changes.length > 0 && <div className="record-balances">
            <h2>Settlement token balances</h2>
            <dl>{record.changes.map(({ account, delta }) =>
              <div key={account}><dt><code>{account}</code></dt><dd>{delta > 0n && '+'}{cash(delta)}</dd></div>)}</dl>
          </div>}
        </>}
        {record?.kind === 'address' && offer && <dl className="offer-details">
          <div><dt>Status</dt><dd>{offer.state}</dd></div>
          <div><dt>Order size</dt><dd>{size(offer.terms.exitLots, offer.terms.lotsPerSol)}</dd></div>
          <div><dt>Sell floor</dt><dd>${number.format(record.floor)}</dd></div>
          <div><dt>Premium</dt><dd>{cash(offer.terms.premium)}</dd></div>
          {(offer.state === 'Filled' || offer.state === 'Underfilled') && <>
            <div><dt>Filled</dt><dd>{size(offer.fillLots, offer.terms.lotsPerSol)}</dd></div>
            <div><dt>Claim payout</dt><dd>{cash(offer.state === 'Underfilled' ? offer.terms.exitLots / offer.terms.lotsPerSol * ATOMS_PER_USDC : 0n)}</dd></div>
          </>}
        </dl>}
      </section>
    </main>
  </>;
}
