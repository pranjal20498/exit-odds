import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Exit Odds | SOL exit ticket',
  description: 'Plan a price-bounded Phoenix SOL perpetual exit and evaluate a funded claim on its fill.',
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
