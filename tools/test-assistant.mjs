import assert from 'node:assert/strict';
import test from 'node:test';
import spec from '../site/claude-tools.json' with { type: 'json' };
import { captions, createToolHandlers, needsFirmwareApproval } from '../site/assistant/tools.js';
import { applyPCB } from '../site/assistant/pcb-review.js';
import { sendLocal } from '../site/assistant/local-chat.js';

test('every advertised tool has a handler and a progress label', () => {
  const handlers = createToolHandlers({ workspace: {} });
  const names = spec.tools.map(({ name }) => name).sort();
  assert.deepEqual(Object.keys(handlers).sort(), names);
  assert.deepEqual(Object.keys(captions).sort(), names);
  for (const name of names) assert.equal(typeof handlers[name], 'function', name);
});

test('firmware previews allow verification but defer other editors', () => {
  for (const name of ['get_component', 'read_simulator', 'press_button', 'build_firmware'])
    assert.equal(needsFirmwareApproval(name), false, name);
  for (const name of ['build_enclosure', 'get_pcb_placement', 'execute_schematic_script'])
    assert.equal(needsFirmwareApproval(name), true, name);
});

test('a new turn keeps the draft but must read placement again', async () => {
  const footprint = { draft: { spec: { name: 'TestDisplay', pads: [{ number: '1' }] } } };
  const outline = [
    [0, 0],
    [20, 0],
    [20, 20],
    [0, 20],
  ];
  const board = {
    source: '(kicad_pcb)',
    outlineClosed: true,
    geometry: [{ $: 'board', outline: [{ outline }] }],
    unrouted: 0,
  };
  const editor = { whenIdle() {}, placement: () => board, snapshot: () => board };
  const turn = () =>
    createToolHandlers({
      workspace: { openPCB: () => editor },
      footprint,
      setSource() {},
      previewOpen: () => false,
    });
  const first = turn();
  await first.get_pcb_placement({ name: 'get_pcb_placement' });
  const move = { args: { ref: 'U1', dx_mm: 1, dy_mm: 1 } };
  await assert.rejects(first.move_component(move), /Expected one footprint/);
  const next = turn();
  await assert.rejects(next.move_component(move), /get_pcb_placement first/);
  const [result] = await next.get_pcb_placement({ name: 'get_pcb_placement' });
  assert.equal(JSON.parse(result.text).generatedFootprint.name, 'TestDisplay');
});

test('an approval invalidated while opening KiCad never translates the board', async () => {
  const editor = { translate: assert.fail };
  await assert.rejects(
    applyPCB(
      { board: { editor } },
      async () => editor,
      () => false,
    ),
    /session changed/,
  );
});

test('local chat posts tool results, then stops and drains a paused turn', async (t) => {
  const calls = [];
  const events = [
    { type: 'start', session: 'local' },
    { type: 'tool', id: 'a' },
    { type: 'tool', id: 'b' },
    { type: 'tool', id: 'c' },
    { type: 'error', text: 'session stopped' },
  ];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const body = JSON.parse(options.body);
    if (path === '/api/chat') {
      assert.equal(body.history.length, 10);
      return new Response(events.map((ev) => JSON.stringify(ev) + '\n').join(''));
    }
    assert.equal(path, '/api/result/local');
    calls.push(body);
    return Response.json({ ok: true });
  });
  const result = { error: false, content: [{ type: 'text', text: 'ok' }] };
  const tools = [];
  await sendLocal({
    prompt: 'test',
    history: Array(12).fill({ role: 'user', text: 'hello' }),
    signal: new AbortController().signal,
    emit: (event) => assert.equal(event.type, 'start'),
    tool: async ({ id }) => {
      tools.push(id);
      return id === 'b' ? { pause: true } : result;
    },
  });
  assert.deepEqual(tools, ['a', 'b']);
  assert.deepEqual(calls, [{ id: 'a', ...result }, { stop: true }]);
});
