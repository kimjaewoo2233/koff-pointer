import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KoffPointerClient, SnapshotOptimizer } from '@koff-pointer/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const DIST_PREFIX = DIST_DIR.endsWith(path.sep) ? DIST_DIR : `${DIST_DIR}${path.sep}`;
const PORT = Number(process.env.KOFF_POINTER_STUDIO_PORT ?? 4173);
const HOST = process.env.KOFF_POINTER_STUDIO_HOST ?? '127.0.0.1';

const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  'http://127.0.0.1:4174',
  'http://localhost:4174',
]);

// DNS-rebinding guard: only accept requests addressed to loopback host names.
const ALLOWED_HOSTS = new Set(
  ['127.0.0.1', 'localhost', HOST]
    .filter((h) => h && h !== '0.0.0.0' && h !== '::')
    .flatMap((h) => (PORT === 80 ? [h, `${h}:${PORT}`] : [`${h}:${PORT}`]))
    .map((h) => h.toLowerCase()),
);

const MAX_BODY_BYTES = 64 * 1024;

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function isAllowedHost(req) {
  const host = req.headers.host;
  return typeof host === 'string' && ALLOWED_HOSTS.has(host.toLowerCase());
}

function isJsonContentType(req) {
  const mediaType = String(req.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return mediaType === 'application/json';
}

const client = new KoffPointerClient({ autoStart: false });
const optimizer = new SnapshotOptimizer();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function corsHeadersFor(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  if (ALLOWED_ORIGINS.has(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
  }
  return null;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      reject(httpError(413, `Payload too large (max ${MAX_BODY_BYTES} bytes)`));
      return;
    }

    const chunks = [];
    let received = 0;
    let aborted = false;

    req.on('data', (c) => {
      if (aborted) return;
      received += c.length;
      if (received > MAX_BODY_BYTES) {
        aborted = true;
        chunks.length = 0;
        reject(httpError(413, `Payload too large (max ${MAX_BODY_BYTES} bytes)`));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(httpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  const pathname = urlObj.pathname;
  const corsHeaders = corsHeadersFor(req);

  if (!isAllowedHost(req)) {
    return sendJson(res, 403, { ok: false, error: 'Host not allowed' });
  }

  if (req.method === 'OPTIONS') {
    if (corsHeaders === null) {
      return sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked' });
    }
    res.writeHead(204, corsHeaders);
    res.end();
    return;
  }

  if (pathname.startsWith('/api/')) {
    if (corsHeaders === null) {
      return sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked' });
    }

    if (req.method === 'POST' && !isJsonContentType(req)) {
      return sendJson(
        res,
        415,
        { ok: false, error: 'Content-Type must be application/json' },
        corsHeaders,
      );
    }

    try {
      if (pathname === '/api/status' && req.method === 'GET') {
        const data = await client.status();
        return sendJson(res, 200, { ok: true, connected: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursors' && req.method === 'GET') {
        const data = await client.listCursors();
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursor/skin' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.setSkin(body.sessionId ?? 'default', body.skin);
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursor/move' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.move({
          sessionId: body.sessionId ?? 'default',
          x: Number(body.x),
          y: Number(body.y),
          label: body.label,
          preset: body.preset,
          targetWidth: body.targetWidth,
        });
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursor/click' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.click({
          sessionId: body.sessionId ?? 'default',
          x: body.x !== undefined ? Number(body.x) : undefined,
          y: body.y !== undefined ? Number(body.y) : undefined,
          ref: body.ref,
          label: body.label,
          preset: body.preset,
          mode: body.mode ?? 'virtual',
        });
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursor/hide' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.hideCursor(body.sessionId);
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/cursor/demo' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.demoTour({
          sessionId: body.sessionId ?? 'default',
          multi: Boolean(body.multi),
        });
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/apps' && req.method === 'GET') {
        const data = await client.listApps();
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/apps/snapshot' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const sessionId = String(body.sessionId ?? 'default');
        const appName = String(body.appName ?? '');
        const mode = String(body.mode ?? 'compact');
        const query = String(body.query ?? '');
        const topK = Number(body.topK ?? 8);

        const data = await client.snapshot(appName, {
          sessionId,
          interactiveOnly: body.interactiveOnly !== false,
          maxDepth: Number(body.maxDepth ?? 8),
          maxVisited: body.maxVisited !== undefined ? Number(body.maxVisited) : undefined,
          ocrFallback: Boolean(body.ocrFallback),
          windowId: typeof body.windowId === 'string' ? body.windowId : undefined,
        });

        const { optimization: rawOpt, telemetry: summary } = optimizer.optimize({
          sessionId,
          appName: data.appName,
          elements: data.elements,
          mode,
          query,
          topK,
        });

        const optimization =
          rawOpt.effectiveMode === 'topk'
            ? {
                mode: rawOpt.mode,
                query: rawOpt.query,
                dsl: rawOpt.dsl,
                rawTokens: rawOpt.rawTokens,
                optimizedTokens: rawOpt.optimizedTokens,
                savedTokens: rawOpt.savedTokens,
                savingsPct: rawOpt.savingsPct,
                keptCount: rawOpt.keptCount,
                prunedCount: rawOpt.prunedCount,
                foldedCount: rawOpt.foldedCount ?? 0,
                ocrFallbackUsed: Boolean(data.ocrFallbackUsed),
                ocrCount: data.ocrCount ?? 0,
                ...(data.ocrError ? { ocrError: data.ocrError } : {}),
                ...(data.windowId ? { windowId: data.windowId } : {}),
                matches: (rawOpt.matches ?? []).map((m) => m.element),
              }
            : {
                mode: rawOpt.mode,
                dsl: rawOpt.dsl,
                rawTokens: rawOpt.rawTokens,
                optimizedTokens: rawOpt.optimizedTokens,
                savedTokens: rawOpt.savedTokens,
                savingsPct: rawOpt.savingsPct,
                keptCount: rawOpt.keptCount,
                prunedCount: rawOpt.prunedCount,
                foldedCount: rawOpt.foldedCount ?? 0,
                ocrFallbackUsed: Boolean(data.ocrFallbackUsed),
                ocrCount: data.ocrCount ?? 0,
                ...(data.ocrError ? { ocrError: data.ocrError } : {}),
                ...(data.windowId ? { windowId: data.windowId } : {}),
                ...(rawOpt.effectiveMode === 'diff'
                  ? {
                      added: rawOpt.added,
                      changed: rawOpt.changed,
                      removed: rawOpt.removed,
                    }
                  : {}),
              };

        return sendJson(
          res,
          200,
          {
            ok: true,
            ...data,
            optimization,
            telemetry: summary,
          },
          corsHeaders,
        );
      }
      if (pathname === '/api/apps/click' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.click({
          sessionId: body.sessionId ?? 'default',
          ref: body.ref,
          label: body.label ?? body.ref,
          mode: 'virtual',
        });
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/locks' && req.method === 'GET') {
        const data = await client.listLocks();
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/locks/acquire' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.lockApp(
          String(body.appName ?? ''),
          String(body.sessionId ?? 'default'),
          Number(body.ttlSec ?? 15),
        );
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/locks/release' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const data = await client.unlockApp(
          body.appName ? String(body.appName) : undefined,
          String(body.sessionId ?? 'default'),
        );
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/batch' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const actions = Array.isArray(body.actions) ? body.actions : [];
        const data = await client.batch({
          sessionId: body.sessionId ?? 'default',
          appName: body.appName ? String(body.appName) : undefined,
          actions,
          stopOnError: body.stopOnError !== false,
        });
        const summary = optimizer.recordBatch(actions.length);
        return sendJson(res, 200, { ok: true, ...data, telemetry: summary }, corsHeaders);
      }
      if (pathname === '/api/telemetry' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, telemetry: optimizer.getTelemetry() }, corsHeaders);
      }
      if (pathname === '/api/agents/pause' && req.method === 'POST') {
        const data = await client.pauseAgents();
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      if (pathname === '/api/agents/resume' && req.method === 'POST') {
        const data = await client.resumeAgents();
        return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
      }
      return sendJson(res, 404, { ok: false, error: 'Not found' }, corsHeaders);
    } catch (err) {
      const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 503;
      if (statusCode === 413) {
        res.on('finish', () => req.destroy());
      }
      return sendJson(
        res,
        statusCode,
        {
          ok: false,
          ...(statusCode === 503 ? { connected: false } : {}),
          error: err instanceof Error ? err.message : String(err),
        },
        statusCode === 413 ? { ...corsHeaders, Connection: 'close' } : corsHeaders,
      );
    }
  }

  // Static files from dist/ (strict prefix + regular file check)
  const rel = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.resolve(DIST_DIR, `.${rel}`);
  const isInsideDist = fullPath.startsWith(DIST_PREFIX);
  let isRegularFile = false;
  if (isInsideDist && fs.existsSync(fullPath)) {
    try {
      isRegularFile = fs.statSync(fullPath).isFile();
    } catch {
      isRegularFile = false;
    }
  }

  if (!isInsideDist || !isRegularFile) {
    const fallback = path.join(DIST_DIR, 'index.html');
    if (fs.existsSync(fallback)) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(fallback).pipe(res);
      return;
    }
    res.writeHead(404);
    res.end('Not found. Run pnpm --filter @koff-pointer/studio build first.');
    return;
  }

  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`[koff-pointer-studio] Listening on http://${HOST}:${PORT}\n`);
});
