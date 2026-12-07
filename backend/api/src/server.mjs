import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHandler } from './handler.mjs';
import { createPilot } from './pilot.mjs';

const port = Number(process.env.EXIT_ODDS_API_PORT ?? '8787');
const origin = process.env.EXIT_ODDS_FRONTEND_ORIGIN ?? 'http://127.0.0.1:5173';
const handler = createHandler({ pilot: createPilot(process.env) });
const release = await readFile(new URL('../release-id', import.meta.url), 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return '';
});

createServer(async (request, response) => {
  if (/^[a-f0-9]{40}$/.test(release)) response.setHeader('x-exit-odds-release', release);
  response.setHeader('vary', 'Origin');
  if (request.headers.origin === origin) {
    response.setHeader('access-control-allow-origin', origin);
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    response.setHeader('access-control-allow-headers', 'content-type, solana-client');
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204).end();
    return;
  }
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16_384) {
        response.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const result = await handler({
      rawPath: new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
      requestContext: { http: { method: request.method } },
      body: Buffer.concat(chunks).toString('utf8'),
    });
    response.writeHead(result.statusCode, result.headers).end(result.body);
  } catch {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
}).listen(port, '127.0.0.1', () => console.log(`Exit Odds API listening on http://127.0.0.1:${port}`));
