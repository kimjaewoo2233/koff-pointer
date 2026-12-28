import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KoffPointerClient,
  SnapshotOptimizer,
  StudioAppClickRequestSchema,
  StudioBatchRequestSchema,
  StudioClickRequestSchema,
  StudioDemoRequestSchema,
  StudioHideRequestSchema,
  StudioLockAcquireRequestSchema,
  StudioLockReleaseRequestSchema,
  StudioMoveRequestSchema,
  StudioSkinRequestSchema,
  StudioSnapshotRequestSchema,
} from '@koff-pointer/core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = path.join(__dirname, 'dist');
const ALLOWED_BIND_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MAX_BODY_BYTES = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function buildAllowedOrigins(activePort) {
  return new Set([
    `http://127.0.0.1:${activePort}`,
    `http://localhost:${activePort}`,
    `http://[::1]:${activePort}`,
    'http://127.0.0.1:4174',
    'http://localhost:4174',
    'http://[::1]:4174',
  ]);
}

// DNS-rebinding guard: only accept requests addressed to loopback host names.
function buildAllowedHosts(activePort, host) {
  const names = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', host]);
  const out = new Set();
  for (const raw of names) {
    const h = raw === '::1' ? '[::1]' : raw;
    if (!h) continue;
    if (activePort === 80) {
      out.add(h.toLowerCase());
    }
    out.add(`${h}:${activePort}`.toLowerCase());
  }
  return out;
}

function isAllowedHost(req, activePort, host) {
  const hdr = req.headers.host;
  return typeof hdr === 'string' && buildAllowedHosts(activePort, host).has(hdr.toLowerCase());
}

function isJsonContentType(req) {
  const mediaType = String(req.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return mediaType === 'application/json';
}

function corsHeadersFor(req, activePort) {
  const origin = req.headers.origin;
  if (!origin) return {};
  if (buildAllowedOrigins(activePort).has(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
  }
  return null;
}

function parseBody(schema, body) {
  try {
    return schema.parse(body);
  } catch (err) {
    if (err && typeof err === 'object' && err.name === 'ZodError' && Array.isArray(err.issues)) {
      const summary = err.issues
        .map((issue) => {
          const p = Array.isArray(issue.path) && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
          return `${p}${issue.message}`;
        })
        .join('; ');
      throw httpError(400, `Invalid request payload: ${summary}`);
    }
    throw httpError(400, err instanceof Error ? err.message : 'Invalid request payload');
  }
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

export function createStudioServer(options = {}) {
  const host = String(options.host ?? process.env.KOFF_POINTER_STUDIO_HOST ?? '127.0.0.1').trim();
  const normalizedHost = host === '[::1]' ? '::1' : host;
  if (!ALLOWED_BIND_HOSTS.has(normalizedHost)) {
    throw new Error(
      'KOFF_POINTER_STUDIO_HOST must be a loopback address (127.0.0.1, localhost, or ::1).',
    );
  }

  const configuredPort = Number(options.port ?? process.env.KOFF_POINTER_STUDIO_PORT ?? 4173);
  const distDir = path.resolve(options.distDir ?? DEFAULT_DIST_DIR);
  const distPrefix = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;
  const client = options.client ?? new KoffPointerClient({ autoStart: false });
  const optimizer = options.optimizer ?? new SnapshotOptimizer();

  const server = http.createServer(async (req, res) => {
    const addr = server.address();
    const activePort = addr && typeof addr === 'object' ? addr.port : configuredPort;
    const hostForUrl = normalizedHost.includes(':') ? `[${normalizedHost}]` : normalizedHost;
    const urlObj = new URL(req.url ?? '/', `http://${hostForUrl}:${activePort}`);
    const pathname = urlObj.pathname;
    const corsHeaders = corsHeadersFor(req, activePort);

    if (!isAllowedHost(req, activePort, normalizedHost)) {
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
          const body = parseBody(StudioSkinRequestSchema, await readJsonBody(req));
          const data = await client.setSkin(body.sessionId ?? 'default', body.skin);
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/cursor/move' && req.method === 'POST') {
          const body = parseBody(StudioMoveRequestSchema, await readJsonBody(req));
          const data = await client.move({
            sessionId: body.sessionId ?? 'default',
            x: body.x,
            y: body.y,
            label: body.label,
            preset: body.preset,
            targetWidth: body.targetWidth,
          });
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/cursor/click' && req.method === 'POST') {
          const body = parseBody(StudioClickRequestSchema, await readJsonBody(req));
          const data = await client.click({
            sessionId: body.sessionId ?? 'default',
            appName: body.appName,
            x: body.x,
            y: body.y,
            ref: body.ref,
            label: body.label,
            preset: body.preset,
            mode: body.mode ?? 'virtual',
          });
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/cursor/hide' && req.method === 'POST') {
          const body = parseBody(StudioHideRequestSchema, await readJsonBody(req));
          const data = await client.hideCursor(body.sessionId);
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/cursor/demo' && req.method === 'POST') {
          const body = parseBody(StudioDemoRequestSchema, await readJsonBody(req));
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
          const body = parseBody(StudioSnapshotRequestSchema, await readJsonBody(req));
          const sessionId = body.sessionId ?? 'default';
          const mode = body.mode ?? 'auto';
          const interactiveOnly = body.interactiveOnly !== false;
          const maxDepth = body.maxDepth ?? 8;
          const ocrFallback = Boolean(body.ocrFallback);
          const query = body.query ?? '';
          const topK = body.topK ?? 8;

          const data = await client.snapshot(body.appName, {
            sessionId,
            interactiveOnly,
            maxDepth,
            maxVisited: body.maxVisited,
            ocrFallback,
            windowId: body.windowId,
          });

          const resolvedWindowId = body.windowId ?? data.windowId;
          const viewport =
            body.viewportOnly && interactiveOnly && mode !== 'topk'
              ? data.windowBounds
              : undefined;

          const { optimization: rawOpt, telemetry: summary } = optimizer.optimize({
            sessionId,
            appName: data.appName,
            elements: data.elements,
            mode,
            query,
            topK,
            viewport,
            windowId: resolvedWindowId,
            interactiveOnly,
            maxDepth,
            ocrFallback,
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
          const body = parseBody(StudioAppClickRequestSchema, await readJsonBody(req));
          const data = await client.click({
            sessionId: body.sessionId ?? 'default',
            appName: body.appName,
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
          const body = parseBody(StudioLockAcquireRequestSchema, await readJsonBody(req));
          const data = await client.lockApp(
            body.appName,
            body.sessionId ?? 'default',
            body.ttlSec ?? 15,
            { windowId: body.windowId, waitMs: body.waitMs ?? 0 },
          );
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/locks/release' && req.method === 'POST') {
          const body = parseBody(StudioLockReleaseRequestSchema, await readJsonBody(req));
          const data = await client.unlockApp(
            body.appName,
            body.sessionId ?? 'default',
            body.windowId,
          );
          return sendJson(res, 200, { ok: true, ...data }, corsHeaders);
        }
        if (pathname === '/api/batch' && req.method === 'POST') {
          const body = parseBody(StudioBatchRequestSchema, await readJsonBody(req));
          const sessionId = body.sessionId ?? 'default';
          const data = await client.batch({
            sessionId,
            appName: body.appName,
            windowId: body.windowId,
            waitMs: body.waitMs,
            actions: body.actions,
            stopOnError: body.stopOnError !== false,
            ...(body.afterSnapshot ? { afterSnapshot: body.afterSnapshot } : {}),
          });
          let summary = optimizer.recordBatch(body.actions.length);
          let afterSnapshot;
          if (body.afterSnapshot && data.afterSnapshot && !data.afterSnapshot.error) {
            const aMode = body.afterSnapshot.mode ?? 'auto';
            const aInteractiveOnly = body.afterSnapshot.interactiveOnly !== false;
            const aMaxDepth = body.afterSnapshot.maxDepth ?? 8;
            const aOcrFallback = Boolean(body.afterSnapshot.ocrFallback);
            const aWindowId = body.windowId ?? data.afterSnapshot.windowId;
            const aViewport =
              body.afterSnapshot.viewportOnly && aInteractiveOnly && aMode !== 'topk'
                ? data.afterSnapshot.windowBounds
                : undefined;
            const { optimization, telemetry } = optimizer.optimize({
              sessionId,
              appName: data.afterSnapshot.appName,
              elements: data.afterSnapshot.elements,
              mode: aMode,
              query: body.afterSnapshot.query ?? '',
              topK: body.afterSnapshot.topK ?? 8,
              viewport: aViewport,
              windowId: aWindowId,
              interactiveOnly: aInteractiveOnly,
              maxDepth: aMaxDepth,
              ocrFallback: aOcrFallback,
            });
            summary = telemetry;
            afterSnapshot = {
              appName: data.afterSnapshot.appName,
              ...(data.afterSnapshot.windowId ? { windowId: data.afterSnapshot.windowId } : {}),
              mode: optimization.effectiveMode === 'diff' ? optimization.mode : optimization.effectiveMode,
              count: optimization.keptCount,
              dsl: optimization.dsl,
              optimization: {
                rawTokens: optimization.rawTokens,
                optimizedTokens: optimization.optimizedTokens,
                savedTokens: optimization.savedTokens,
                savingsPct: optimization.savingsPct,
              },
            };
          }
          return sendJson(
            res,
            200,
            { ok: true, ...data, ...(afterSnapshot ? { afterSnapshot } : {}), telemetry: summary },
            corsHeaders,
          );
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
    const fullPath = path.resolve(distDir, `.${rel}`);
    const isInsideDist = fullPath.startsWith(distPrefix);
    let isRegularFile = false;
    if (isInsideDist && fs.existsSync(fullPath)) {
      try {
        isRegularFile = fs.statSync(fullPath).isFile();
      } catch {
        isRegularFile = false;
      }
    }

    if (!isInsideDist || !isRegularFile) {
      const fallback = path.join(distDir, 'index.html');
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

  return { server, host: normalizedHost, port: configuredPort };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const { server, host, port } = createStudioServer();
  const displayHost = host.includes(':') ? `[${host}]` : host;
  server.listen(port, host, () => {
    process.stdout.write(`[koff-pointer-studio] Listening on http://${displayHost}:${port}\n`);
  });
}
