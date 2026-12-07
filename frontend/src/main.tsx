import { Buffer } from 'buffer';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import Landing from './landing';
import './globals.css';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';

globalThis.Buffer ??= Buffer;

const root = document.getElementById('root');
if (!root) throw new Error('Missing Exit Odds application root.');
const App = lazy(() => import('./app'));
const RecordPage = lazy(() => import('./record'));
const query = new URLSearchParams(window.location.search);
const ticket = /^\/app\/?$/.test(window.location.pathname) || query.has('intent');
const record = ticket && query.has('record');
document.title = record ? 'Exit Odds | On-chain record' : ticket ? 'Exit Odds | SOL exit ticket' : 'Exit Odds | Funded claims on your SOL exit';
createRoot(root).render(
  <StrictMode>
    {ticket ? <Suspense fallback={<main className="shell py-12" aria-busy="true">Loading Exit Odds…</main>}>
      {record ? <RecordPage kind={query.get('record')} id={query.get('id') ?? ''} /> : <App />}
    </Suspense> : <Landing />}
  </StrictMode>,
);
