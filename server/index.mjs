/**
 * TubeBrief server: static frontend + /api/transcript.
 * Zero web-framework dependencies: just Node's http module, bgutils-js and jsdom.
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractVideo, AppError } from './youtube.mjs';
import { listChannelVideos } from './channel.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const VERSION = '1.1.0';
const MAX_BODY_BYTES = 16 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data: https://i.ytimg.com",
    "connect-src 'self' https:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; '),
};

class RateLimiter {
  constructor({ windowMs = 60_000, max = 90 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
  }

  /** @returns {{ allowed: boolean, retryAfterSeconds: number }} */
  consume(key) {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((time) => time > cutoff);
    if (list.length >= this.max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000));
      this.hits.set(key, list);
      return { allowed: false, retryAfterSeconds };
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) {
      for (const [entryKey, times] of this.hits) {
        if (!times.some((time) => time > cutoff)) this.hits.delete(entryKey);
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendApiError(res, statusCode, code, message, extraHeaders = {}) {
  sendJson(res, statusCode, { ok: false, error: { code, message } }, extraHeaders);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new AppError('PAYLOAD_TOO_LARGE', 'The request body is too large.', 413);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new AppError('INVALID_JSON', 'The request body must be a JSON object.', 400);
  }
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function clientKey(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

async function handleApi(req, res, url, context) {
  const cors = corsHeaders();

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { ...cors, 'Content-Length': '0' });
    res.end();
    return;
  }

  if (url.pathname === '/api/health') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Use GET for this endpoint.', cors);
      return;
    }
    sendJson(
      res,
      200,
      {
        ok: true,
        service: 'tubebrief',
        version: VERSION,
        uptimeSeconds: Math.round(process.uptime()),
      },
      cors,
    );
    return;
  }

  if (url.pathname === '/api/transcript') {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Use POST with a JSON body: { "url": "..." }.', {
        ...cors,
        Allow: 'POST, OPTIONS',
      });
      return;
    }

    if (context.rateLimit.enabled) {
      const limit = context.rateLimiter.consume(clientKey(req));
      if (!limit.allowed) {
        sendApiError(
          res,
          429,
          'RATE_LIMITED',
          `Too many links at once. Please wait ${limit.retryAfterSeconds} seconds and try again.`,
          { ...cors, 'Retry-After': String(limit.retryAfterSeconds) },
        );
        return;
      }
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      if (error instanceof AppError) {
        sendApiError(res, error.status, error.code, error.message, cors);
      } else {
        sendApiError(res, 400, 'BAD_REQUEST', 'Could not read the request body.', cors);
      }
      return;
    }

    const target = typeof body.url === 'string' ? body.url.trim() : '';
    if (!target) {
      sendApiError(res, 400, 'INVALID_URL', 'Paste a YouTube video link to analyze.', cors);
      return;
    }
    if (target.length > 2048) {
      sendApiError(res, 400, 'INVALID_URL', 'That link is too long to be a YouTube video URL.', cors);
      return;
    }

    const lang =
      typeof body.lang === 'string' && /^(?:auto|[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})?)$/.test(body.lang)
        ? body.lang
        : 'auto';

    const startedAt = Date.now();
    try {
      const result = await extractVideo(target, { lang });
      context.log(
        `POST /api/transcript 200 ${Date.now() - startedAt}ms (${result.video.id}, ${result.transcript.segments.length} cues)`,
      );
      sendJson(res, 200, { ok: true, ...result, meta: { service: 'tubebrief', version: VERSION } }, cors);
    } catch (error) {
      if (error instanceof AppError) {
        context.log(`POST /api/transcript ${error.status} ${error.code} ${Date.now() - startedAt}ms`);
        sendApiError(res, error.status, error.code, error.message, cors);
      } else {
        context.error(`Unexpected transcript error: ${error?.stack || error}`);
        sendApiError(
          res,
          500,
          'INTERNAL_ERROR',
          'Something went wrong while analyzing this video. Please try again.',
          cors,
        );
      }
    }
    return;
  }

  if (url.pathname === '/api/channel') {
    if (req.method !== 'POST') {
      sendApiError(res, 405, 'METHOD_NOT_ALLOWED', 'Use POST with a JSON body: { "url": "..." }.', {
        ...cors,
        Allow: 'POST, OPTIONS',
      });
      return;
    }

    if (context.rateLimit.enabled) {
      const limit = context.rateLimiter.consume(clientKey(req));
      if (!limit.allowed) {
        sendApiError(
          res,
          429,
          'RATE_LIMITED',
          `Too many requests. Please wait ${limit.retryAfterSeconds} seconds and try again.`,
          { ...cors, 'Retry-After': String(limit.retryAfterSeconds) },
        );
        return;
      }
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      if (error instanceof AppError) {
        sendApiError(res, error.status, error.code, error.message, cors);
      } else {
        sendApiError(res, 400, 'BAD_REQUEST', 'Could not read the request body.', cors);
      }
      return;
    }

    const target = typeof body.url === 'string' ? body.url.trim() : '';
    if (!target) {
      sendApiError(res, 400, 'INVALID_CHANNEL', 'Paste a YouTube channel link, @handle, or channel ID.', cors);
      return;
    }
    if (target.length > 2048) {
      sendApiError(res, 400, 'INVALID_CHANNEL', 'That link is too long to be a valid channel URL.', cors);
      return;
    }

    const limitCount = Math.max(1, Math.min(Number(body.limit) || 500, 1000));
    const startedAt = Date.now();
    try {
      const result = await listChannelVideos(target, { limit: limitCount });
      context.log(
        `POST /api/channel 200 ${Date.now() - startedAt}ms (${result.channel?.name || target}, ${result.total} videos)`,
      );
      sendJson(res, 200, { ok: true, ...result, meta: { service: 'tubebrief', version: VERSION } }, cors);
    } catch (error) {
      if (error instanceof AppError) {
        context.log(`POST /api/channel ${error.status} ${error.code} ${Date.now() - startedAt}ms`);
        sendApiError(res, error.status, error.code, error.message, cors);
      } else {
        context.error(`Unexpected channel error: ${error?.stack || error}`);
        sendApiError(
          res,
          500,
          'INTERNAL_ERROR',
          'Something went wrong while loading this channel. Please try again.',
          cors,
        );
      }
    }
    return;
  }

  sendApiError(res, 404, 'NOT_FOUND', 'Unknown API endpoint.', cors);
}

async function serveStatic(req, res, url, context) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  if (pathname === '/') pathname = '/index.html';
  if (pathname.includes('\0')) {
    res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  const relative = path.normalize(pathname).replace(/^([/\\])+/, '');
  const filePath = path.resolve(context.publicDir, relative);
  const publicRoot = path.resolve(context.publicDir);
  if (filePath !== publicRoot && !filePath.startsWith(publicRoot + path.sep)) {
    res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Do not serve dot-files even if someone adds them to public/.
  if (path.relative(publicRoot, filePath).split(path.sep).some((part) => part.startsWith('.'))) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  if (stat.isDirectory()) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const etag = `W/"${stat.size}-${Math.round(stat.mtimeMs)}"`;
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    ETag: etag,
  };

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...SECURITY_HEADERS, ETag: etag, 'Cache-Control': 'no-cache' });
    res.end();
    return;
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    res.destroy();
  });
  stream.pipe(res);
}

/**
 * Create the HTTP server.
 * @param {{ publicDir?: string, rateLimit?: { enabled?: boolean, windowMs?: number, max?: number }, log?: Function, error?: Function }} [options]
 */
export function createApp(options = {}) {
  const context = {
    publicDir: options.publicDir ?? DEFAULT_PUBLIC_DIR,
    rateLimiter: new RateLimiter({
      windowMs: options.rateLimit?.windowMs ?? 60_000,
      max: options.rateLimit?.max ?? 90,
    }),
    rateLimit: { enabled: options.rateLimit?.enabled ?? true },
    log: options.log ?? ((message) => console.log(message)),
    error: options.error ?? ((message) => console.error(message)),
  };

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, context);
        return;
      }
      await serveStatic(req, res, url, context);
    } catch (error) {
      context.error(`Unhandled request error: ${error?.stack || error}`);
      if (!res.headersSent) {
        res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal server error');
    }
  });
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const host = process.env.HOST || '0.0.0.0';
  const server = createApp();

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Stop the other process or start with PORT=4180 npm start.`);
    } else {
      console.error('Server error:', error);
    }
    process.exit(1);
  });

  server.listen(port, host, () => {
    const shownHost = host === '0.0.0.0' || host === '::' ? 'localhost' : host;
    console.log(`TubeBrief is running at http://${shownHost}:${port}`);
    console.log('Press Ctrl+C to stop.');
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export { RateLimiter };


