// File: src/connect/proxy.ts
//
// `muster connect` — a local proxy client (MUS-27, design doc §8). Serves
// the SPA and forwards /api + /mcp upstream with the user's bearer token,
// streaming SSE and MCP Streamable HTTP responses through unmodified.
//
// Holds no database — no sync, no reconciliation. Loopback is not a
// security boundary (any local process can reach 127.0.0.1), so every
// local request must carry a per-session local token minted at startup;
// requests without it are refused before anything is forwarded.
//
// The SPA learns that token from the HTML of its own shell, so the shell is
// itself a credential and must not be readable by other web origins. Every
// request is therefore first checked by loopbackOriginGuard: the Host header
// must name a loopback address (a DNS-rebinding page reaches 127.0.0.1 under
// its own hostname, and would otherwise read the token same-origin), and
// requests that a browser labels as coming from another site are refused.

import express, { Request, Response, NextFunction } from 'express';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import fs from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ATTACHMENT_PATH } from '../shared/attachments.js';
import { parseCookies } from '../shared/cookies.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ConnectProxyOptions {
  /** e.g. https://muster.example.com — no trailing slash. */
  upstreamUrl: string;
  /** PAT attached to every forwarded request; never sent to the local client. */
  upstreamToken: string;
  /** Gates local /api and /mcp access — loopback is not a security boundary on its own. */
  localToken: string;
  /** Defaults to the repo's public/ directory. */
  publicDir?: string;
}

const FORWARDED_REQUEST_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'content-length',
  'content-type',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'last-event-id',
  'mcp-protocol-version',
  'mcp-session-id',
  'user-agent',
]);

const FORWARDED_RESPONSE_HEADERS = new Set([
  'cache-control',
  'content-disposition',
  'content-encoding',
  'content-length',
  // An uploaded file must stay as inert here as on the server itself.
  'content-security-policy',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'mcp-protocol-version',
  'mcp-session-id',
  'retry-after',
  'vary',
  'x-content-type-options',
]);

function selectHeaders(
  source: http.IncomingHttpHeaders,
  allowed: Set<string>,
): http.OutgoingHttpHeaders {
  const selected: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(source)) {
    if (allowed.has(name.toLowerCase()) && value !== undefined) selected[name] = value;
  }
  return selected;
}

/** Consume the loopback-only query credential before crossing the trust boundary. */
function upstreamPath(basePath: string, originalUrl: string): string {
  const local = new URL(originalUrl, 'http://muster-loopback.invalid');
  local.searchParams.delete('local_token');
  return `${basePath}${local.pathname}${local.search}`;
}

/** Refuses any local request that doesn't carry the local token — via header (fetch/MCP clients) or query string (native EventSource can't set headers). */
/**
 * An <img> can send neither the Authorization header nor, without putting the
 * token in the page's text, a query credential. The shell therefore also sets
 * a cookie that only opens attachment reads. Cookies ignore the port, so its
 * name carries the port, and its value is derived from the local token:
 * another local server that receives it cannot call the API with it.
 */
function attachmentCookie(req: Request, localToken: string): { name: string; value: string } {
  return {
    name: `muster_attachments_${req.socket.localPort}`,
    value: createHmac('sha256', localToken).update('attachments').digest('hex'),
  };
}

function hasAttachmentCookie(req: Request, localToken: string): boolean {
  if (req.method !== 'GET' || !req.originalUrl.startsWith(`${ATTACHMENT_PATH}/`)) return false;
  const { name, value } = attachmentCookie(req, localToken);
  const sent = Buffer.from(parseCookies(req.headers.cookie)[name] ?? '');
  const expected = Buffer.from(value);
  return sent.length === expected.length && timingSafeEqual(sent, expected);
}

export function requireLocalToken(localToken: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers['authorization'];
    const headerToken = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : null;
    const queryToken = typeof req.query.local_token === 'string' ? req.query.local_token : null;

    if (headerToken === localToken || queryToken === localToken || hasAttachmentCookie(req, localToken)) {
      next();
      return;
    }

    res.status(401).json({
      error: 'unauthorized',
      message: 'This is the local muster connect proxy. Requests must carry the loopback token minted at startup (Authorization: Bearer <token>, or ?local_token=<token> for EventSource).',
    });
  };
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);

function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Browser-facing gate in front of everything this proxy serves.
 *
 * - Host must be a loopback name. The proxy only listens on 127.0.0.1, so any
 *   other Host means a rebinding page (or a misconfigured client); refusing
 *   it keeps the token-bearing shell away from foreign origins.
 * - An Origin header, when present, must be exactly this proxy's own origin.
 *   Non-browser clients (MCP agents, curl) send none and are unaffected.
 * - Sec-Fetch-Site cross-site/same-site is refused, except a plain top-level
 *   GET navigation (a link to the UI from elsewhere), whose response the
 *   linking page can never read. An absent header is allowed — only
 *   browsers send it.
 */
export function loopbackOriginGuard(req: Request, res: Response, next: NextFunction): void {
  const host = hostnameOf(req.headers.host);
  if (!host || !LOOPBACK_HOSTNAMES.has(host)) {
    res.status(421).json({
      error: 'misdirected_request',
      message: 'The muster connect proxy only answers to loopback hostnames (127.0.0.1, localhost, [::1]).',
    });
    return;
  }

  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${req.headers.host}`) {
    res.status(403).json({ error: 'cross_site_request', message: 'The muster connect proxy refuses requests from other origins.' });
    return;
  }

  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
    const topLevelNavigation = SAFE_METHODS.has(req.method)
      && req.headers['sec-fetch-mode'] === 'navigate'
      && (req.headers['sec-fetch-dest'] === undefined || req.headers['sec-fetch-dest'] === 'document');
    if (!topLevelNavigation) {
      res.status(403).json({ error: 'cross_site_request', message: 'The muster connect proxy refuses requests from other origins.' });
      return;
    }
  }
  next();
}

/**
 * Streams a request through to the upstream Muster server unmodified.
 * Deliberately raw (http.request + pipe), not a buffering client — SSE and
 * MCP Streamable HTTP responses must reach the local client live, or agents
 * hang and the board stops updating.
 */
export function proxyToUpstream(upstreamUrl: string, upstreamToken: string) {
  const target = new URL(upstreamUrl);
  const lib = target.protocol === 'https:' ? https : http;
  const basePath = target.pathname === '/' ? '' : target.pathname.replace(/\/$/, '');

  return (req: Request, res: Response) => {
    const headers = selectHeaders(req.headers, FORWARDED_REQUEST_HEADERS);
    // The local token gated access to *this* proxy — it is never the
    // upstream's credential and must not leak past this hop.
    headers['authorization'] = `Bearer ${upstreamToken}`;
    headers['host'] = target.host;

    const proxyReq = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: upstreamPath(basePath, req.originalUrl),
      method: req.method,
      headers,
    }, (proxyRes) => {
      // Cookies, redirects, forwarding metadata and hop-by-hop headers from a
      // remote origin must never acquire authority on the loopback origin.
      res.writeHead(
        proxyRes.statusCode || 502,
        selectHeaders(proxyRes.headers, FORWARDED_RESPONSE_HEADERS),
      );
      // Establish SSE/MCP connections immediately, even if the upstream has
      // only sent headers and its first event/keep-alive is still pending.
      res.flushHeaders();
      proxyRes.pipe(res, { end: true });
    });

    proxyReq.on('error', (err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.status(502).json({
        error: 'upstream_unreachable',
        message: `Cannot reach the Muster server at ${upstreamUrl}: ${err.message}`,
      });
    });

    req.on('aborted', () => proxyReq.destroy());
    res.on('close', () => {
      if (!proxyReq.destroyed) proxyReq.destroy();
    });
    req.pipe(proxyReq, { end: true });
  };
}

/** Serves index.html with a `muster-local-token` meta tag injected, so the SPA (served by this same proxy) can read the token and attach it to its own requests without it ever touching the network in plaintext beyond loopback. */
function serveSpaShell(publicDir: string, localToken: string) {
  const indexPath = path.join(publicDir, 'index.html');
  return (req: Request, res: Response, next: NextFunction) => {
    if (!fs.existsSync(indexPath)) {
      next();
      return;
    }
    // The shell carries the local token: keep it out of caches, and keep
    // the UI from being framed (clickjacking) by another origin.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    const cookie = attachmentCookie(req, localToken);
    res.setHeader('Set-Cookie', `${cookie.name}=${cookie.value}; Path=${ATTACHMENT_PATH}/; HttpOnly; SameSite=Strict`);
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    const html = fs.readFileSync(indexPath, 'utf-8');
    const injected = html.includes('</head>')
      ? html.replace('</head>', `  <meta name="muster-local-token" content="${localToken}">\n  </head>`)
      : html;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(injected);
  };
}

export function createConnectApp(options: ConnectProxyOptions): express.Express {
  const publicDir = options.publicDir || path.join(__dirname, '../../public');
  const app = express();

  // No body-parsing middleware here — req must stay an unconsumed stream
  // for proxyToUpstream() to pipe it through.
  const gate = requireLocalToken(options.localToken);
  const forward = proxyToUpstream(options.upstreamUrl, options.upstreamToken);

  app.use(loopbackOriginGuard);

  app.use('/api', gate, forward);
  app.post('/mcp', gate, forward);

  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir, { index: false }));
  }

  const spaShell = serveSpaShell(publicDir, options.localToken);
  app.get('*', (req, res, next) => {
    // Exact match on /mcp — not startsWith, which would also swallow the
    // SPA's own /mcp/authorize consent screen (MUS-29).
    if (req.path.startsWith('/api') || req.path === '/mcp') {
      next();
      return;
    }
    spaShell(req, res, next);
  });

  return app;
}
