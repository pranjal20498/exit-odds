import { Buffer } from 'buffer';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import Landing from './landing';
import './globals.css';

globalThis.Buffer ??= Buffer;

const root = document.getElementById('root');
if (!root) throw new Error('Missing Exit Odds application root.');
const App = lazy(() => import('./app'));
const ticket = /^\/app\/?$/.test(window.location.pathname) || new URLSearchParams(window.location.search).has('intent');
document.title = ticket ? 'Exit Odds | SOL exit ticket' : 'Exit Odds | Funded claims on your SOL exit';
createRoot(root).render(
  <StrictMode>
    {ticket ? <Suspense fallback={<main className="shell py-12" aria-busy="true">Opening your exit ticket…</main>}><App /></Suspense> : <Landing />}
  </StrictMode>,
);
