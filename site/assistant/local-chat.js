const post = (url, data, signal) =>
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bench': '1' },
    body: JSON.stringify(data),
    signal,
  });

// The local CLI streams newline-delimited events and waits for each
// tool result on a separate request. It cannot resume a paused turn.
export async function sendLocal({ prompt, history, signal, emit, tool, ...settings }) {
  let session,
    complete = false,
    paused = false;
  const stop = () => {
    if (session) post('/api/result/' + session, { stop: true }).catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const res = await post(
      '/api/chat',
      { ...settings, prompt, history: history.slice(-10) },
      signal,
    );
    if (!res.ok) throw Error((await res.json()).error || 'Claude is unavailable.');
    let buffer = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const raw of lines) {
        if (paused) continue;
        const ev = JSON.parse(raw);

        if (ev.type === 'start') session = ev.session;
        if (ev.type === 'done') complete = true;
        if (ev.type === 'tool') {
          const result = await tool(ev);
          if (result.pause) {
            // End the local CLI session without dispatching the blocked
            // tool. Drain its stream so the next turn can start cleanly.
            await post('/api/result/' + session, { stop: true }, signal);
            complete = true;
            paused = true;
          } else {
            const { id } = ev;
            const { error, content } = result;
            const response = await post('/api/result/' + session, { id, error, content }, signal);
            if (!response.ok || !(await response.json()).ok)
              throw Error('The tool request expired.');
          }
        } else emit(ev);
      }
    }
    if (!complete) throw Error('The connection closed before Claude finished.');
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
