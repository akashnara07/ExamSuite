import type { IncomingMessage, ServerResponse } from 'node:http';

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024; // 2 MB, matching Express body limit

export interface ServerlessRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}

export interface ServerlessResponse extends ServerResponse {
  status?: (statusCode: number) => ServerlessResponse;
  json?: (body: unknown) => ServerlessResponse | void;
}

export function sendJson(
  res: ServerlessResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>
): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const target = res.status(statusCode);
    if (typeof target.json === 'function') {
      target.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
}

export function getClientIp(req: ServerlessRequest): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  if (typeof raw === 'string' && raw.trim()) {
    const first = raw.split(',')[0]?.trim();
    if (first && first.length <= 64) {
      return first;
    }
  }
  const realIp = req.headers['x-real-ip'];
  const realRaw = Array.isArray(realIp) ? realIp[0] : realIp;
  if (typeof realRaw === 'string' && realRaw.trim() && realRaw.trim().length <= 64) {
    return realRaw.trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function assertHttpMethod(
  req: ServerlessRequest,
  res: ServerlessResponse,
  allowedMethod: 'GET' | 'POST'
): boolean {
  const method = (req.method || '').toUpperCase();
  if (method === allowedMethod) {
    return true;
  }
  res.setHeader('Allow', allowedMethod);
  sendJson(res, 405, {
    ok: false,
    available: false,
    error: `Method ${method || 'UNKNOWN'} not allowed. Use ${allowedMethod}.`,
  });
  return false;
}

export function getQueryParam(req: ServerlessRequest, name: string): string {
  const fromQuery = req.query?.[name];
  if (typeof fromQuery === 'string') return fromQuery;
  if (Array.isArray(fromQuery) && typeof fromQuery[0] === 'string') {
    return fromQuery[0];
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const val = parsed.searchParams.get(name);
      if (val) return val;
    } catch {
      // Ignore malformed URL
    }
  }
  return '';
}

export async function readJsonBody<T = unknown>(
  req: ServerlessRequest
): Promise<{ ok: true; body: T | undefined } | { ok: false; status: number; error: string }> {
  // Vercel Node.js runtime & Express middleware pre-populate req.body when Content-Type is JSON
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      const trimmed = req.body.trim();
      if (!trimmed) return { ok: true, body: undefined };
      if (Buffer.byteLength(trimmed, 'utf-8') > MAX_JSON_BODY_BYTES) {
        return { ok: false, status: 413, error: 'Request payload exceeds 2 MB limit.' };
      }
      try {
        return { ok: true, body: JSON.parse(trimmed) as T };
      } catch {
        return { ok: false, status: 400, error: 'Invalid JSON request body.' };
      }
    }
    if (Buffer.isBuffer(req.body)) {
      if (req.body.byteLength > MAX_JSON_BODY_BYTES) {
        return { ok: false, status: 413, error: 'Request payload exceeds 2 MB limit.' };
      }
      const text = req.body.toString('utf-8').trim();
      if (!text) return { ok: true, body: undefined };
      try {
        return { ok: true, body: JSON.parse(text) as T };
      } catch {
        return { ok: false, status: 400, error: 'Invalid JSON request body.' };
      }
    }
    if (typeof req.body === 'object' && req.body !== null) {
      return { ok: true, body: req.body as T };
    }
    return { ok: false, status: 400, error: 'Unsupported request body format.' };
  }

  // Fallback for raw Node.js IncomingMessage streams
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result: { ok: true; body: T | undefined } | { ok: false; status: number; error: string }
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        finish({ ok: false, status: 413, error: 'Request payload exceeds 2 MB limit.' });
        req.resume();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      if (chunks.length === 0) {
        finish({ ok: true, body: undefined });
        return;
      }
      const text = Buffer.concat(chunks).toString('utf-8').trim();
      if (!text) {
        finish({ ok: true, body: undefined });
        return;
      }
      try {
        finish({ ok: true, body: JSON.parse(text) as T });
      } catch {
        finish({ ok: false, status: 400, error: 'Invalid JSON request body.' });
      }
    });

    req.on('error', () => {
      finish({ ok: false, status: 400, error: 'Failed to read request body.' });
    });
  });
}
