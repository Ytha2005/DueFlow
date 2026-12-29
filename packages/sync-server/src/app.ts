import type { EncryptedVaultEnvelope } from '@dueflow/core';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';

export interface SyncServerOptions {
  dataDir: string;
  publicDir?: string;
  maxBodyBytes?: number;
}

const SYNC_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function setCors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        rejectBody(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', rejectBody);
  });
}

function validateEnvelope(obj: unknown): obj is EncryptedVaultEnvelope {
  if (!obj || typeof obj !== 'object') return false;
  const e = obj as Record<string, unknown>;
  return (
    e.alg === 'AES-256-GCM' &&
    typeof e.version === 'number' &&
    typeof e.iv === 'string' &&
    e.iv.length >= 12 &&
    e.iv.length <= 32 &&
    BASE64URL_RE.test(e.iv) &&
    typeof e.ciphertext === 'string' &&
    e.ciphertext.length >= 16 &&
    BASE64URL_RE.test(e.ciphertext) &&
    typeof e.updatedAt === 'string'
  );
}

/**
 * Zero-knowledge E2EE sync relay + Mobile PWA static host.
 * Only accepts opaque AES-256-GCM ciphertext envelopes; never sees keys, tasks, or cookies.
 */
export function createSyncServer(options: SyncServerOptions): Server {
  const dataDir = resolve(options.dataDir);
  const publicDir = options.publicDir ? resolve(options.publicDir) : null;
  const maxBodyBytes = options.maxBodyBytes ?? 512 * 1024; // 512 KB

  mkdirSync(dataDir, { recursive: true });

  return createServer(async (req, res) => {
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        service: 'dueflow-sync-server',
        mode: 'zero-knowledge-e2ee',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const vaultMatch = pathname.match(/^\/api\/vault\/([^/]+)$/);
    if (vaultMatch) {
      const syncId = decodeURIComponent(vaultMatch[1]);
      if (!SYNC_ID_RE.test(syncId)) {
        sendJson(res, 400, { error: 'Invalid syncId format' });
        return;
      }
      const vaultFile = join(dataDir, `${syncId}.json`);

      if (req.method === 'GET') {
        if (!existsSync(vaultFile)) {
          sendJson(res, 404, { error: 'Vault not found' });
          return;
        }
        try {
          const raw = readFileSync(vaultFile, 'utf-8');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(raw);
        } catch {
          sendJson(res, 500, { error: 'Failed to read vault' });
        }
        return;
      }

      if (req.method === 'PUT') {
        try {
          const raw = await readBody(req, maxBodyBytes);
          const parsed = JSON.parse(raw) as unknown;
          if (!validateEnvelope(parsed)) {
            sendJson(res, 400, {
              error: 'Only valid AES-256-GCM encrypted vault envelopes are accepted.',
            });
            return;
          }
          // Store ONLY strict envelope fields so no extraneous plaintext fields can ever sneak in
          const sanitized: EncryptedVaultEnvelope = {
            version: parsed.version,
            alg: 'AES-256-GCM',
            iv: parsed.iv,
            ciphertext: parsed.ciphertext,
            updatedAt: parsed.updatedAt,
          };
          const tmp = `${vaultFile}.${process.pid}.${Date.now()}.tmp`;
          writeFileSync(tmp, JSON.stringify(sanitized), 'utf-8');
          renameSync(tmp, vaultFile);
          sendJson(res, 200, { ok: true, version: sanitized.version, updatedAt: sanitized.updatedAt });
        } catch (err) {
          const status =
            err && typeof err === 'object' && 'statusCode' in err
              ? Number((err as { statusCode: number }).statusCode)
              : 400;
          sendJson(res, status, { error: err instanceof Error ? err.message : 'Bad request' });
        }
        return;
      }

      if (req.method === 'DELETE') {
        rmSync(vaultFile, { force: true });
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    // Serve Mobile PWA static assets
    if (publicDir && req.method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const normalized = normalize(rel);
      const target = resolve(publicDir, normalized);

      if (target.startsWith(publicDir) && existsSync(target) && statSync(target).isFile()) {
        const ext = extname(target);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': ext === '.html' || target.endsWith('sw.js') ? 'no-cache' : 'public, max-age=31536000, immutable',
        });
        res.end(readFileSync(target));
        return;
      }

      const fallbackIndex = join(publicDir, 'index.html');
      if (existsSync(fallbackIndex)) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(readFileSync(fallbackIndex));
        return;
      }
    }

    sendJson(res, 404, { error: 'Not found' });
  });
}
