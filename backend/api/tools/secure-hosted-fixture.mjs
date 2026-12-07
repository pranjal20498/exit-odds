import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const path = require.resolve('@ellipsis-labs/rise/litesvm');
const source = await readFile(path, 'utf8');
const target = /(\bKEYPAIR_BASE_SEED\s*=\s*)["']rise-configurable-localnet-v1["']/g;
const matches = [...source.matchAll(target)];
if (matches.length !== 1) throw new Error('The pinned Phoenix fixture no longer exposes the expected seed.');
const patched = source.replace(target, '$1process.env.EXIT_ODDS_VENUE_SEED');
await writeFile(path, patched);
