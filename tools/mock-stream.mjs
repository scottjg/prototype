export function sse(blocks) {
  const events = [{ type: 'message_start', message: { role: 'assistant', content: [] } }];
  blocks.forEach(({ name, input, text }, index) => {
    const content_block = name
      ? { type: 'tool_use', id: 'call' + index, name, input: {} }
      : { type: 'text', text: '' };
    events.push({ type: 'content_block_start', index, content_block });
    const data = name ? JSON.stringify(input) : text;
    for (let i = 0; i < data.length; i += 17) {
      const part = data.slice(i, i + 17);
      const delta = name
        ? { type: 'input_json_delta', partial_json: part }
        : { type: 'text_delta', text: part };
      events.push({ type: 'content_block_delta', index, delta });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push(
    {
      type: 'message_delta',
      delta: { stop_reason: blocks.some((b) => b.name) ? 'tool_use' : 'end_turn' },
    },
    { type: 'message_stop' },
  );
  return events
    .map((e) => 'event: ' + e.type + '\r\ndata: ' + JSON.stringify(e) + '\r\n\r\n')
    .join('');
}
