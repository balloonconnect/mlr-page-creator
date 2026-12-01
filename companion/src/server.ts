import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser } from 'playwright-core';
import { DEFAULT_SCAN, type ScanOptions } from '../../src/shared/website';
import type { DeviceType } from '../../src/shared/messages';
import { launchBrowser } from './browser';
import { ScanJob } from './crawler';
import { LiveManager } from './live';

export const VERSION = '1.0.0';
const MAX_BODY = 1_000_000;
/** Only the Figma plugin iframe (origin "null") and figma.com may talk to this service from a browser. */
const ALLOWED_ORIGINS = new Set(['null', 'https://www.figma.com', 'https://figma.com']);

export interface ServerHandle {
  port: number;
  pairingCode: () => string;
  close: () => Promise<void>;
}

export interface ServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  /** extra allowed Origin values (tests) */
  extraOrigins?: string[];
  pairingCode?: string;
  quiet?: boolean;
  browser?: Browser;
}

function newCode(): string {
  const a = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${a.slice(0, 4)}-${a.slice(4)}`;
}
const eq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export async function startServer(o: ServerOptions = {}): Promise<ServerHandle> {
  const host = o.host ?? '127.0.0.1'; // never listen on a public interface
  const dataDir = o.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mlr-capture-'));
  const browser = o.browser ?? (await launchBrowser());
  const live = new LiveManager(browser);
  const jobs = new Map<string, ScanJob>();
  const tokens = new Set<string>();
  let code = o.pairingCode ?? newCode();
  let failures = 0;
  let lockedUntil = 0;
  const origins = new Set([...ALLOWED_ORIGINS, ...(o.extraOrigins ?? [])]);
  const say = (m: string) => (o.quiet ? undefined : console.log(m));

  const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const isBuf = Buffer.isBuffer(body);
    res.writeHead(status, { 'content-type': isBuf ? headers['content-type'] ?? 'application/octet-stream' : 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(isBuf ? body : JSON.stringify(body));
  };
  const readBody = (req: http.IncomingMessage): Promise<any> =>
    new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let n = 0;
      req.on('data', (c: Buffer) => {
        n += c.length;
        if (n > MAX_BODY) {
          reject(new Error('Request too large'));
          req.destroy();
        } else parts.push(c);
      });
      req.on('end', () => {
        if (!parts.length) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    // Browser requests from any other web page are refused outright (DNS-rebinding / CSRF protection).
    if (origin !== undefined && !origins.has(origin)) return send(res, 403, { error: 'Origin not allowed' });
    const hostHdr = String(req.headers.host ?? '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(hostHdr)) return send(res, 403, { error: 'Host not allowed' });
    const cors: Record<string, string> = origin !== undefined ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-max-age': '600', vary: 'Origin' } : {};
    const reply = (status: number, body: unknown, h: Record<string, string> = {}) => send(res, status, body, { ...cors, ...h });
    if (req.method === 'OPTIONS') return reply(204, '');

    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      const route = `${req.method} /${parts[0] ?? ''}`;

      if (route === 'GET /health') return reply(200, { name: 'mlr-capture', version: VERSION });

      if (route === 'POST /pair') {
        if (Date.now() < lockedUntil) return reply(429, { error: 'Too many wrong codes. Wait a minute and try again.' });
        const b = await readBody(req);
        if (typeof b.code === 'string' && eq(b.code.trim().toUpperCase(), code)) {
          failures = 0;
          const token = crypto.randomBytes(24).toString('hex');
          tokens.add(token);
          code = newCode(); // single use
          say(`Plugin paired. New pairing code for the next device: ${code}`);
          return reply(200, { token });
        }
        if (++failures >= 5) {
          lockedUntil = Date.now() + 60_000;
          failures = 0;
        }
        return reply(401, { error: 'Wrong pairing code.' });
      }

      // ---- everything below needs the pairing token
      const auth = String(req.headers.authorization ?? '');
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!token || ![...tokens].some((t) => eq(t, token))) return reply(401, { error: 'Not paired. Enter the pairing code shown in the capture service window.' });

      if (route === 'POST /scan') {
        const b = (await readBody(req)) as Partial<ScanOptions> & { url?: string };
        if (!b.url) return reply(400, { error: 'url is required' });
        const id = crypto.randomUUID();
        const job = new ScanJob(id, { ...b, url: b.url }, path.join(dataDir, id), browser);
        jobs.set(id, job);
        if ((b as { mode?: string }).mode === 'crawl') void job.crawl(); else void job.run();
        return reply(200, { jobId: id, start: job.start });
      }

      if (parts[0] === 'jobs' && parts[1]) {
        const job = jobs.get(parts[1]);
        if (!job) return reply(404, { error: 'Unknown job' });
        if (req.method === 'GET' && parts.length === 2) return reply(200, job.eventsSince(Number(url.searchParams.get('since') ?? 0) || 0));
        if (req.method === 'POST' && parts[2] === 'cancel') {
          job.cancel();
          return reply(200, { ok: true });
        }
        if (req.method === 'POST' && parts[2] === 'capture') {
          const b = await readBody(req);
          const urls: string[] = Array.isArray(b.urls) ? b.urls.map(String) : [];
          if (!urls.length) return reply(400, { error: 'No pages selected.' });
          void job.capture(urls, typeof b.interactions === 'boolean' ? b.interactions : undefined);
          return reply(200, { ok: true, count: urls.length });
        }
        if (req.method === 'POST' && parts[2] === 'rescan') {
          const b = await readBody(req);
          const urls: string[] = Array.isArray(b.urls) ? b.urls : [b.url];
          void (async () => {
            for (const u of urls) await job.rescan(String(u)).catch((e) => job.events.push({ t: 'log', msg: `Rescan failed: ${(e as Error).message}` }));
          })();
          return reply(200, { ok: true });
        }
        if (req.method === 'DELETE' && parts.length === 2) {
          job.cancel();
          jobs.delete(job.id);
          fs.rmSync(path.join(dataDir, job.id), { recursive: true, force: true });
          return reply(200, { ok: true });
        }
        if (req.method === 'GET' && parts[2] === 'shot' && parts[3]) {
          const name = parts[3];
          if (!/^i\d+-\d+$/.test(name)) return reply(400, { error: 'bad name' });
          const f = path.join(dataDir, job.id, 'shots', name + '.png');
          if (!fs.existsSync(f)) return reply(404, { error: 'No such screenshot' });
          return reply(200, fs.readFileSync(f), { 'content-type': 'image/png' });
        }
      }

      if (route === 'POST /live' && parts.length === 1) {
        const b = await readBody(req);
        const job = jobs.get(String(b.jobId));
        if (!job) return reply(404, { error: 'Unknown job' });
        const device: DeviceType = b.device === 'mobile' ? 'mobile' : 'desktop';
        const vp = device === 'mobile' ? job.opts.mobile : job.opts.desktop;
        const s = await live.open({ url: String(b.url), start: job.start, hosts: job.opts.approvedHosts, device, viewport: vp, timeoutMs: job.opts.pageTimeoutMs });
        return reply(200, { sid: s.id, viewport: vp, url: s.page.url(), status: s.status });
      }
      if (parts[0] === 'live' && parts[1]) {
        const sid = parts[1];
        if (req.method === 'GET' && parts[2] === 'frame') return reply(200, await live.frame(sid), { 'content-type': 'image/jpeg' });
        if (req.method === 'POST' && parts[2] === 'input') return reply(200, await live.input(sid, await readBody(req)));
        if (req.method === 'POST' && parts[2] === 'capture') {
          const b = await readBody(req);
          const job = jobs.get(String(b.jobId));
          if (!job) return reply(404, { error: 'Unknown job' });
          const s = live.get(sid);
          const base = `i${Date.now() % 1_000_000}${Math.floor(Math.random() * 1000)}`;
          const r = await live.capture(sid, path.join(dataDir, job.id), base, job.opts.maxPageHeight);
          // item ids are allocated by the job; move the files to that id so /shot/<id>-<n> works
          const item = job.addManual(s.device, r.url, r.title, String(b.description ?? ''), r.status, r.cap);
          for (let i = 0; i < r.cap.chunks.length; i++) fs.renameSync(path.join(dataDir, job.id, 'shots', `${base}-${i}.png`), path.join(dataDir, job.id, 'shots', `${item.id}-${i}.png`));
          return reply(200, { item });
        }
        if (req.method === 'DELETE') {
          await live.close(sid);
          return reply(200, { ok: true });
        }
      }
      return reply(404, { error: 'Not found' });
    } catch (e) {
      return reply(500, { error: (e as Error).message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 7842, host, resolve);
  });
  const port = (server.address() as { port: number }).port;
  say(`\nMLR capture service ${VERSION} listening on http://${host}:${port} (local only)`);
  say(`Pairing code: ${code}   <- enter this in the plugin (Live Website > URL screen)\n`);

  return {
    port,
    pairingCode: () => code,
    async close() {
      for (const j of jobs.values()) j.cancel();
      await live.closeAll();
      await new Promise<void>((r) => server.close(() => r()));
      if (!o.browser) await browser.close().catch(() => undefined);
      if (!o.dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// run directly: `npm start`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.MLR_PORT ?? 7842);
  startServer({ port }).then((h) => {
    const stop = () => void h.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  }).catch((e) => {
    console.error('Could not start the capture service:', e.message);
    process.exit(1);
  });
}
void DEFAULT_SCAN;
