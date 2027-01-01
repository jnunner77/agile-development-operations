import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { sendJson } from '../respond.ts';

// What everyone but administrators gets past the monthly traffic limit: one small sign-in page for
// pages, and a short refusal for the rest. Refusals still use some billed traffic.

const REFUSED = "This month's traffic limit has been reached, so only administrators can use this for now.";
const REFUSED_TOKEN =
  "This month's traffic limit has been reached, so API tokens are refused. An administrator can lift it in Project settings → Traffic.";

function load(dir: string | undefined, name: string): Buffer | undefined {
  if (!dir) return undefined;
  try {
    return fs.readFileSync(path.join(dir, name));
  } catch {
    return undefined;
  }
}

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: Buffer | string, cache: string): void {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': cache });
  res.end(req.method === 'HEAD' ? undefined : body);
}

export type ClosedCount = 'page' | 'script' | 'other';

/** Which allowance a turned-away request uses, so a tab that keeps retrying can't use up the sign-in page's. */
export function closedCount(method: string, path: string): ClosedCount {
  if (method !== 'GET' && method !== 'HEAD') return 'other';
  if (path === '/closed.js') return 'script';
  const at = path.toLowerCase();
  if (at === '/api' || at.startsWith('/api/')) return 'other';
  return /\.(?!html$)[a-z0-9]+$/.test(at) ? 'other' : 'page';
}

/** Answers requests the closed server turns away; `closed.html` and `closed.js` come from the built client. */
export function closedAnswers(staticDir: string | undefined): (req: IncomingMessage, res: ServerResponse, urlPath: string, token: boolean) => void {
  const page = load(staticDir, 'closed.html');
  const script = load(staticDir, 'closed.js');
  return (req, res, urlPath, token) => {
    const lower = urlPath.toLowerCase();
    const api = lower === '/api' || lower.startsWith('/api/');
    const read = req.method === 'GET' || req.method === 'HEAD';
    // Cached, so that loading the page again costs one request.
    if (read && !api && urlPath === '/closed.js' && script) return send(req, res, 200, 'text/javascript; charset=utf-8', script, 'public, max-age=3600');
    if (read && !api) {
      if (page) return send(req, res, 503, 'text/html; charset=utf-8', page, 'no-store');
      return send(req, res, 503, 'text/plain; charset=utf-8', REFUSED, 'no-store');
    }
    res.setHeader('Cache-Control', 'no-store');
    sendJson(res, 503, { error: token ? REFUSED_TOKEN : REFUSED, code: 'traffic_limit' });
  };
}
