/**
 * The metering gateway: how Codex and Antigravity use an API key.
 *
 * Neither CLI can cap its own spending in dollars, and a key in a CLI's environment is one `printenv` away from the
 * model. So the CLI is pointed at this small server on 127.0.0.1 with a placeholder key. The gateway
 *  - forwards only model calls, only to the vendor's own API host, and only for the model of this run;
 *  - adds the real key itself, so the CLI and its shell commands never hold it;
 *  - reads the token counts from every answer, prices them, and refuses further calls once the cap is reached
 *    (a call already on its way finishes, so the cap can be passed by at most what is in flight);
 *  - refuses the vendor's hosted web tools, so "no network" holds on the vendor's side too.
 * It lives for one CLI run. The path carries a random part, so other programs on this Mac cannot use it.
 */
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { costUsd, priceOf } from './models.ts';

export type GatewayVendor = 'openai' | 'google';
export interface GatewayOptions {
  vendor: GatewayVendor;
  model: string;
  key: string;
  capUsd: number;
  /** Test seam: a mock vendor on this machine. */
  upstream?: string;
}
export interface Gateway { url: string; port: number; spent(): { usd: number; calls: number; capped: boolean }; close(): Promise<void> }

const UPSTREAM: Record<GatewayVendor, string> = { openai: 'https://api.openai.com', google: 'https://generativelanguage.googleapis.com' };
const MAX_BODY = 64 * 1024 * 1024;

/** The calls each CLI needs; everything else on the vendor's API (files, stored data, other models) is refused. */
function allowed(vendor: GatewayVendor, method: string, path: string, model: string): 'model' | 'free' | null {
  const p = path.split('?')[0]!;
  if (vendor === 'openai') {
    if (method === 'GET' && p === '/v1/models') return 'free';
    return method === 'POST' && (p === '/v1/responses' || p === '/v1/responses/compact') ? 'model' : null;
  }
  if (method === 'GET' && /^\/v1(?:beta|alpha)?\/models(\/[\w.-]+)?$/.test(p)) return 'free';
  const m = /^\/v1(?:beta|alpha)?\/models\/([\w.-]+):(\w+)$/.exec(p);
  if (method !== 'POST' || !m || m[1] !== model) return null;
  return m[2] === 'countTokens' ? 'free' : m[2] === 'generateContent' || m[2] === 'streamGenerateContent' ? 'model' : null;
}

const OPENAI_TOOLS = ['function', 'custom', 'namespace', 'local_shell', 'tool_search'];

/** Why a request body is refused, or null. */
export function bodyProblem(vendor: GatewayVendor, body: string, model: string): string | null {
  let b: any;
  try { b = JSON.parse(body); } catch { return 'the request is not JSON'; }
  const tools: any[] = Array.isArray(b.tools) ? b.tools : [];
  if (vendor === 'openai') {
    if (b.model !== model) return `this run may only use ${model}`;
    if (b.background === true) return 'background calls are not allowed: they could not be counted';
    const hosted = tools.find((t) => !OPENAI_TOOLS.includes(t?.type));
    return hosted ? `the hosted tool "${hosted.type}" is not allowed` : null;
  }
  const hosted = tools.flatMap((t) => Object.keys(t ?? {})).find((k) => k !== 'functionDeclarations' && k !== 'function_declarations');
  return hosted ? `the hosted tool "${hosted}" is not allowed` : null;
}

export interface Usage { /** Not cached. */ input: number; cached: number; output: number }

/** Token counts from one answer (a JSON body, or server-sent events: the last count wins). */
export function usageOf(vendor: GatewayVendor, text: string): Usage | null {
  const objs: any[] = [];
  const add = (t: string) => { try { objs.push(JSON.parse(t)); } catch { /* not JSON */ } };
  if (/^\s*[[{]/.test(text)) add(text);
  else for (const l of text.split('\n')) if (l.startsWith('data:') && /usage/i.test(l)) add(l.slice(5));
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  let found: Usage | null = null;
  for (const o of objs.flat()) {
    const u = vendor === 'openai' ? o?.response?.usage ?? o?.usage : o?.usageMetadata;
    if (!u) continue;
    if (vendor === 'openai') {
      const cached = n(u.input_tokens_details?.cached_tokens);
      found = { input: n(u.input_tokens) - cached, cached, output: n(u.output_tokens) };
    } else {
      const cached = n(u.cachedContentTokenCount);
      found = { input: n(u.promptTokenCount) + n(u.toolUsePromptTokenCount) - cached, cached, output: n(u.candidatesTokenCount) + n(u.thoughtsTokenCount) };
    }
  }
  return found;
}

export async function startGateway(o: GatewayOptions): Promise<Gateway> {
  if (!(o.capUsd > 0)) throw new Error('the gateway needs a cost cap');
  const price = priceOf(o.model);
  const prefix = `/${randomBytes(18).toString('hex')}`;
  const base = new URL(o.upstream ?? UPSTREAM[o.vendor]);
  if (o.upstream && base.hostname !== '127.0.0.1') throw new Error('a test upstream must be on 127.0.0.1');
  let usd = 0;
  let calls = 0;
  let capped = false;

  const refuse = (res: http.ServerResponse, code: number, message: string) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `studio gateway: ${message}`, type: 'invalid_request_error', code, status: 'FAILED_PRECONDITION' } }));
  };

  /** Sends one checked request on with the real key, streams the answer back and counts it. */
  const forward = (req: http.IncomingMessage, res: http.ServerResponse, target: string, body: Buffer, counts: boolean) => {
    const url = new URL(target, base);
    const headers: Record<string, string> = {
      'content-type': 'application/json', accept: String(req.headers.accept ?? '*/*'), 'user-agent': String(req.headers['user-agent'] ?? 'studio'),
      ...(body.length ? { 'content-length': String(body.length) } : {}),
      ...(o.vendor === 'openai' ? { authorization: `Bearer ${o.key}` } : { 'x-goog-api-key': o.key }),
    };
    const up = (base.protocol === 'https:' ? https : http).request(url, { method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, { 'content-type': String(r.headers['content-type'] ?? 'application/json'), ...(r.headers['retry-after'] ? { 'retry-after': String(r.headers['retry-after']) } : {}) });
      const seen: Buffer[] = [];
      let counted = false;
      const done = () => {
        if (!counted && counts) {
          const u = usageOf(o.vendor, Buffer.concat(seen).toString('utf8'));
          if (u) usd += costUsd(price, u);
          // Cut off before the vendor said how much it used: book the request itself, so a cut call is not free.
          else if (r.statusCode === 200) usd += costUsd(price, { input: body.length / 4, cached: 0, output: 0 });
        }
        counted = true;
        res.end();
      };
      r.on('data', (d: Buffer) => { seen.push(d); res.write(d); });
      r.on('end', done);
      r.on('close', done);
      r.on('error', done);
    });
    up.on('error', (e: NodeJS.ErrnoException) => { if (!res.headersSent) refuse(res, 502, `the vendor could not be reached (${e.code ?? 'error'})`); else res.end(); });
    res.on('close', () => up.destroy());
    up.end(body);
  };

  const server = http.createServer((req, res) => {
    if (!req.url?.startsWith(prefix + '/')) return refuse(res, 404, 'not found');
    const target = req.url.slice(prefix.length);
    const kind = allowed(o.vendor, req.method ?? '', target, o.model);
    if (!kind || /[?&]key=/.test(target)) return refuse(res, 403, `this call is not allowed: ${req.method} ${target.split('?')[0]}`);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (d: Buffer) => { size += d.length; if (size <= MAX_BODY) chunks.push(d); });
    req.on('end', () => {
      if (size > MAX_BODY) return refuse(res, 413, 'the request is too large');
      const body = Buffer.concat(chunks);
      if (kind === 'model') {
        if (usd >= o.capUsd) { capped = true; return refuse(res, 400, `cost cap reached ($${usd.toFixed(3)} of $${o.capUsd})`); }
        const bad = bodyProblem(o.vendor, body.toString('utf8'), o.model);
        if (bad) return refuse(res, 403, bad);
        calls++;
      }
      forward(req, res, target, body, kind === 'model');
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}${prefix}`, port,
    spent: () => ({ usd: Math.round(usd * 1e6) / 1e6, calls, capped }),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
