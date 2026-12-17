// Public demo adapter. Never import the local Claude Code/CLI bridge here.
import { readFileSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { accessGate } from './access.mjs';

const spec = JSON.parse(readFileSync(new URL('../site/claude-tools.json', import.meta.url)));
const tools = new Set(spec.tools.map((t) => t.name));
const { models, defaultModel } = JSON.parse(
  readFileSync(new URL('../site/claude-models.json', import.meta.url)),
);
const settings = {
  model: defaultModel,
  output_config: { effort: 'medium' },
  max_tokens: 12000,
  stream: true,
};
const maxBytes = 24 * 1024 * 1024;
// A validated array is one JSON value. Surround its original bytes with the
// fixed server settings instead of re-serializing base64 files on every turn.
const prefixes = new Map(
  Object.keys(models).map((model) => [
    model,
    Buffer.from(JSON.stringify({ ...spec, ...settings, model }).slice(0, -1) + ',"messages":'),
  ]),
);
if (!prefixes.has(settings.model)) throw Error('Missing default demo model.');
async function* outgoing(prefix, body) {
  yield prefix;
  yield body;
  yield Buffer.from('}');
}

// Only accept the message shapes produced by the CAD client. In particular
// never let a caller reference a file in the sponsor's workspace or a URL.
function validMessages(messages) {
  const text = (b) => b?.type === 'text' && typeof b.text === 'string';
  function attachment(b, type, mime) {
    return (
      b?.type === type &&
      b.source?.type === 'base64' &&
      b.source.media_type === mime &&
      typeof b.source.data === 'string' &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(b.source.data)
    );
  }
  function userBlock(b) {
    if (text(b) || attachment(b, 'document', 'application/pdf')) return true;
    return (
      b?.type === 'tool_result' &&
      typeof b.tool_use_id === 'string' &&
      Array.isArray(b.content) &&
      b.content.every((item) => text(item) || attachment(item, 'image', 'image/png'))
    );
  }
  function assistantBlock(b) {
    return (
      text(b) ||
      (b?.type === 'tool_use' && tools.has(b.name)) ||
      (b?.type === 'thinking' && typeof b.signature === 'string') ||
      b?.type === 'redacted_thinking'
    );
  }
  return (
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= 29 &&
    messages.length % 2 === 1 &&
    messages.every(
      (m, i) =>
        m?.role === (i % 2 ? 'assistant' : 'user') &&
        (typeof m.content === 'string' ||
          (Array.isArray(m.content) &&
            m.content.length > 0 &&
            m.content.length <= 100 &&
            m.content.every(i % 2 ? assistantBlock : userBlock))),
    )
  );
}

function billingFailure(status, error) {
  return (
    status === 402 ||
    error?.details?.error_code === 'enforced_spend_limit_reached' ||
    ([400, 429].includes(status) &&
      /^(Your credit balance is too low|You have reached your (?:specified )?(?:workspace )?API usage limits?|(?:Your )?(?:monthly )?spend limit (?:has been )?reached)\b/i.test(
        error?.message,
      ))
  );
}

export function demoServer({ origin, key, verifier, upstream = fetch }) {
  if (!origin || new URL(origin).origin !== origin)
    throw Error('Set DEMO_ORIGIN to the site origin, without a trailing slash.');
  const authorize = accessGate(origin, verifier);
  let active = 0,
    buffered = 0,
    pausedUntil = 0,
    windowEnd = 0,
    total = 0;
  const counts = new Map();
  function limited(ip) {
    if (Date.now() >= windowEnd) {
      counts.clear();
      total = 0;
      windowEnd = Date.now() + 60000;
    }
    const count = counts.get(ip) || 0;
    if (count >= 20 || total >= 60) return true;
    counts.set(ip, count + 1);
    total++;
    return false;
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    function json(status, value) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    }
    const fail = (status, code) => json(status, { code });
    const enabled = !!key && Date.now() >= pausedUntil;
    // This endpoint is only available on loopback, outside Caddy's routes.
    if (req.method === 'GET' && req.url === '/health') return json(200, { enabled });
    try {
      if (!(await authorize(req, res))) return;
    } catch {
      if (!res.headersSent && !res.destroyed) fail(400, 'invalid_request');
      else res.destroy();
      return;
    }
    if (req.method === 'GET' && req.url === '/api/demo') {
      return json(200, { enabled, model: settings.model, effort: settings.output_config.effort });
    }
    if (req.method !== 'POST' || req.url !== '/api/messages') return fail(404, 'not_found');
    if (
      req.headers.origin !== origin ||
      req.headers['content-type'] !== 'application/json' ||
      req.headers.authorization ||
      req.headers['x-api-key']
    )
      return fail(403, 'forbidden');
    if (!enabled) return fail(402, 'demo_unavailable');
    // Older clients send just the message array. Only an allowlisted ID
    // can select a different prefix. All other settings stay server-owned.
    const model = req.headers['x-claude-model'] ?? settings.model;
    const prefix = prefixes.get(model);
    if (!prefix) return fail(422, 'model_unavailable');
    const size = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes) return fail(413, 'size');
    // Caddy replaces X-Real-IP. Bind only to loopback. Keep the number of
    // buffered PDFs small on a 512 MiB machine.
    if (
      active >= 2 ||
      buffered + size > maxBytes ||
      limited(req.headers['x-real-ip'] || req.socket.remoteAddress)
    )
      return fail(429, 'busy');
    active++;
    buffered += size;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const timer = setTimeout(() => controller.abort(), 300000);
    try {
      const body = Buffer.allocUnsafe(size);
      try {
        let offset = 0;
        for await (const chunk of req) offset += chunk.copy(body, offset);
        if (offset !== size) throw Error();
        // Bound JSON complexity before parsing. Large payloads are base64.
        let punctuation = 0;
        for (let i = 0; i < size; i++) {
          const byte = body[i];
          if ((byte === 91 || byte === 123 || byte === 44) && ++punctuation > 80000) throw Error();
        }
        // We inspect only ASCII tags and structure. Validate UTF-8, then use
        // a one-byte view for this check so one Unicode character doesn't
        // double the entire PDF string. Forward the unmodified UTF-8 bytes.
        if (!isUtf8(body) || !validMessages(JSON.parse(body.toString('latin1')))) throw Error();
      } catch {
        return fail(400, 'invalid_request');
      }
      const response = await upstream('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        duplex: 'half',
        headers: {
          'content-type': 'application/json',
          'anthropic-version': '2026-10-21',
          'x-api-key': key,
          'content-length': String(prefix.length + size + 1),
        },
        body: outgoing(prefix, body),
      });
      if (!response.ok) {
        const { status } = response;
        const data = await response.json().catch(() => null);
        if (billingFailure(status, data?.error)) {
          pausedUntil = Date.now() + 60000;
          return fail(402, 'demo_unavailable');
        }
        // Never relay provider text or details from the sponsor's account.
        if (status === 400) {
          const message = data?.error?.message || '';
          if (/prompt is too long|context (window|length)|too many (input )?tokens/i.test(message))
            return fail(400, 'context_limit');
          if (/too many (pdf )?pages|page limit|maximum (number of )?.{0,10}pages/i.test(message))
            return fail(400, 'pdf_limit');
          if (
            /invalid pdf|pdf.{0,40}(password|encrypted|corrupt)|(?:read|process|parse).{0,20}pdf/i.test(
              message,
            )
          )
            return fail(400, 'pdf_invalid');
          if (/tool_result|tool_use_id|thinking block/i.test(message))
            return fail(400, 'tool_format');
        }
        if (status === 403 || status === 404) return fail(422, 'model_unavailable');
        if (status === 401) return fail(503, 'demo_unavailable');
        return fail([400, 413, 429, 529].includes(status) ? status : 502, 'upstream_error');
      }
      if (!response.headers.get('content-type')?.startsWith('text/event-stream')) throw Error();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      await pipeline(response.body, res);
    } catch {
      if (!res.headersSent && !res.destroyed) fail(502, 'upstream_error');
      else res.destroy();
    } finally {
      clearTimeout(timer);
      active--;
      buffered -= size;
    }
  });
  server.requestTimeout = 60000;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  demoServer({
    origin: process.env.DEMO_ORIGIN,
    key: process.env.ANTHROPIC_API_KEY,
    verifier: process.env.DEMO_PASSWORD_HASH,
  }).listen(6096, '127.0.0.1');
}
