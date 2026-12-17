import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { demoServer } from '../demo/proxy.mjs';
import { passwordHash } from '../demo/access.mjs';
import { sse } from './mock-stream.mjs';

const origin = 'https://example.org',
  key = 'fake-sponsor';
const message = { role: 'user', content: 'Check the board.' };
const password = 'test password + é';
const verifier = await passwordHash(password);
async function start(t, upstream, secret = key, authenticate = true) {
  const server = demoServer({ origin, key: secret, verifier, upstream });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const login = (value, site = origin) =>
    fetch(url + '/login?demo=display', {
      method: 'POST',
      headers: { origin: site },
      redirect: 'manual',
      body: new URLSearchParams({ password: value }),
    });
  const cookie = authenticate
    ? (await login(password)).headers.get('set-cookie').split(';')[0]
    : '';
  return {
    url,
    login,
    cookie,
    status: async () => await (await fetch(url + '/api/demo', { headers: { cookie } })).json(),
    send: (data = [message], headers = {}) =>
      fetch(url + '/api/messages', {
        method: 'POST',
        headers: { origin, cookie, 'content-type': 'application/json', ...headers },
        body: JSON.stringify(data),
      }),
  };
}
test('password required for app, assets, and API, and logout revokes the session', async (t) => {
  assert.throws(() => demoServer({ origin, key }), /DEMO_PASSWORD_HASH/);
  const { url, login, send } = await start(t, () => assert.fail(), key, false);
  const check = (path, cookie = '') =>
    fetch(url + '/session', { redirect: 'manual', headers: { cookie, 'x-forwarded-uri': path } });
  const landing = await check('/?demo=display');
  assert.equal(landing.status, 303);
  assert.equal(landing.headers.get('location'), '/login?demo=display');
  assert.equal((await check('/kicad/index.html')).status, 401);
  assert.equal((await fetch(url + '/api/demo')).status, 401);
  assert.equal((await send()).status, 401);
  assert.equal((await login(password, 'https://other.example')).status, 403);
  const wrong = await login('wrong');
  assert.equal(wrong.status, 401);
  assert(!wrong.headers.has('set-cookie'));
  const signed = await login(password);
  assert.equal(signed.status, 303);
  assert.equal(signed.headers.get('location'), '/?demo=display');
  const session = signed.headers.get('set-cookie');
  for (const attr of [
    '__Host-cad_session=',
    'Max-Age=86400',
    'HttpOnly',
    'Secure',
    'Path=/',
    'SameSite=Lax',
  ])
    assert(session.includes(attr));
  const cookie = session.split(';')[0];
  assert.equal((await check('/', cookie)).status, 204);
  assert.equal((await fetch(url + '/api/demo', { headers: { cookie } })).status, 200);
  const logout = await fetch(url + '/logout', {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin },
  });
  assert.equal(logout.status, 303);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await send([message], { cookie })).status, 401);
  assert.equal((await check('/ui.js', cookie)).status, 401);
});
test('limits failed logins before hashing', async (t) => {
  const { login } = await start(t, () => assert.fail(), key, false);
  for (let i = 0; i < 6; i++) assert.equal((await login('wrong')).status, 401);
  assert.equal((await login('wrong')).status, 429);
});
test('disabled without a key', async (t) => {
  const { status, send } = await start(t, () => assert.fail(), '');
  assert.equal((await status()).enabled, false);
  assert.equal((await send()).status, 402);
});
test('pins the endpoint, tools and default model and streams only upstream content', async (t) => {
  let request;
  const stream = sse([{ text: 'ok' }]);
  const { status, send } = await start(t, async (url, options) => {
    request = { url, ...options };
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream', 'x-secret': key },
    });
  });
  assert.deepEqual(await status(), { enabled: true, model: 'claude-opus-5-5', effort: 'medium' });
  assert.equal(
    (
      await send({
        messages: [message],
        system: 'override',
        model: 'other',
        max_tokens: 90000,
        tools: [],
        stream: false,
      })
    ).status,
    400,
  );
  const res = await send();
  assert.equal(res.headers.get('x-secret'), null);
  assert.equal(await res.text(), stream);
  assert.equal(request.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(request.headers['x-api-key'], key);
  assert(!request.headers.origin);
  assert(!request.headers.cookie);
  const bytes = Buffer.concat(await Array.fromAsync(request.body));
  assert.equal(+request.headers['content-length'], bytes.length);
  const body = JSON.parse(bytes);
  assert.deepEqual(body.messages, [message]);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.notEqual(body.system, 'override');
  assert(body.tools.some((tool) => tool.name === 'get_board'));
  assert.equal(body.max_tokens, 12000);
  assert.equal(body.stream, true);
});
test('allows only configured models while keeping demo settings server-owned', async (t) => {
  const received = [];
  const { send } = await start(t, async (url, options) => {
    const bytes = Buffer.concat(await Array.fromAsync(options.body));
    assert.equal(bytes.length, Number(options.headers['content-length']));
    received.push(JSON.parse(bytes));
    return new Response('ok', { headers: { 'content-type': 'text/event-stream' } });
  });
  for (const model of ['other', '__proto__', 'claude-opus-5-5, claude-sonnet-5-5']) {
    assert.equal((await send([message], { 'x-claude-model': model })).status, 422);
  }
  assert.equal(received.length, 0);
  for (const model of [
    'claude-opus-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    'claude-sonnet-5-5',
  ]) {
    const response = await send([message], { 'x-claude-model': model, 'x-claude-effort': 'max' });
    assert.equal(await response.text(), 'ok');
    const body = received.at(-1);
    assert.equal(body.model, model);
    assert.equal(body.output_config.effort, 'medium');
    assert.equal(body.max_tokens, 12000);
    assert.deepEqual(body.messages, [message]);
  }
});
test('a model permission error leaves other sponsored choices available', async (t) => {
  const { send, status } = await start(t, () =>
    Response.json({ error: { message: key } }, { status: 403 }),
  );
  const response = await send([message], { 'x-claude-model': 'claude-opus-5-5' });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { code: 'model_unavailable' });
  assert.equal((await status()).enabled, true);
});
test('rejects bad origins, incoming credentials and outside file references', async (t) => {
  const { send } = await start(t, () => assert.fail());
  assert.equal((await send({}, { origin: 'https://other.example' })).status, 403);
  assert.equal((await send({}, { 'x-api-key': 'visitor-key' })).status, 403);
  for (const type of ['file', 'url']) {
    const content = [{ type: 'document', source: { type } }];
    assert.equal((await send([{ role: 'user', content }])).status, 400);
  }
});
test('accepts a 16 MiB base64 PDF with a tool round', async (t) => {
  const { send } = await start(
    t,
    () => new Response('ok', { headers: { 'content-type': 'text/event-stream' } }),
  );
  const data = Buffer.alloc(16 * 1024 * 1024).toString('base64');
  const res = await send([
    {
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
      ],
    },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', name: 'get_board', id: 'test', input: {} }],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'test', content: [{ type: 'text', text: '{}' }] },
      ],
    },
  ]);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
});
test('pauses only on billing failures and keeps provider errors private', async (t) => {
  for (const [status, error] of [
    [402, {}],
    [400, { message: 'Your credit balance is too low to access the Anthropic API.' }],
    [400, { message: 'You have reached your specified workspace API usage limits.' }],
    [400, { message: 'You have reached your API usage limit.' }],
    [429, { message: 'Monthly spend limit reached.' }],
    [429, { details: { error_code: 'enforced_spend_limit_reached' } }],
  ]) {
    const client = await start(t, () => Response.json({ error, debug: key }, { status }));
    const response = await client.send();
    assert.equal(response.status, 402);
    assert.deepEqual(await response.json(), { code: 'demo_unavailable' });
    assert.equal((await client.status()).enabled, false);
  }
  for (const code of [400, 429, 529]) {
    const client = await start(t, () =>
      Response.json({ error: { message: key } }, { status: code }),
    );
    const response = await client.send();
    assert.equal(response.status, code);
    assert.deepEqual(await response.json(), { code: 'upstream_error' });
    assert.equal((await client.status()).enabled, true);
  }
});
test('returns only a safe category for recognized provider request errors', async (t) => {
  for (const [message, code] of [
    ['prompt is too long: 300000 tokens', 'context_limit'],
    ['Too many PDF pages', 'pdf_limit'],
    ['Could not parse PDF', 'pdf_invalid'],
    ['Missing tool_use_id', 'tool_format'],
  ]) {
    const client = await start(t, () =>
      Response.json({ error: { message: message + ' ' + key } }, { status: 400 }),
    );
    const response = await client.send();
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code });
    assert.equal((await client.status()).enabled, true);
  }
});
test('rate limits each client before calling Claude', async (t) => {
  let calls = 0;
  const { send } = await start(t, () => {
    calls++;
    return Response.json({}, { status: 400 });
  });
  for (let i = 0; i < 20; i++) assert.equal((await send()).status, 400);
  assert.equal((await send()).status, 429);
  assert.equal(calls, 20);
});
