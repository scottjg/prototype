// User requests and their approved continuations. Keep partial tool inputs
// local until the complete message has arrived, including its stop reason.
const endpoint = 'https://api.anthropic.com/v1/messages';
const errors = {
  401: 'Anthropic rejected the API key. Replace it in API key settings.',
  403: 'Your key does not have permission to use this model. Choose another model.',
  404: 'This model is unavailable for your account. Choose another model.',
  413: 'The request is too large. Start a new conversation.',
  429: 'Claude API rate limit reached. Wait a moment and try again.',
  529: 'Claude is busy. Try again in a moment.',
};

// HTTP 400 covers billing, model configuration, context, tool messages and
// document parsing. The presence of a PDF doesn't tell us which one failed.
async function requestError(response, key, sponsored, turn) {
  const data = await response.json().catch(() => null);
  const stage = turn ? 'after tool results' : 'before any tools ran';
  const label = 'Request rejected ' + stage + ' (HTTP ' + response.status + ').';
  if (sponsored) {
    const reasons = {
      invalid_request: 'The demo server could not validate the message format.',
      context_limit:
        'The request exceeded the model’s context window. Try fewer pages or a shorter conversation.',
      pdf_limit: 'Anthropic rejected the PDF page count. Attach fewer pages.',
      pdf_invalid: 'Anthropic could not read a PDF. Check that the files open without a password.',
      tool_format: 'Anthropic rejected a tool message. Start a new conversation.',
    };
    return Error(
      label +
        ' ' +
        (Object.hasOwn(reasons, data?.code)
          ? reasons[data.code]
          : 'Anthropic rejected the demo request.'),
    );
  }
  // Only show the direct caller their own provider error, as plain text.
  // Never copy a request body, credentials, or large encoded content into chat.
  const message = data?.error?.message;
  const spendLimit =
    data?.error?.details?.error_code === 'enforced_spend_limit_reached' ||
    /credit balance is too low|API usage limits?\b|spend limit (?:has been )?reached/i.test(
      message,
    );
  if (response.status === 429 && !spendLimit) return Error(errors[429]);
  const detail =
    typeof message === 'string'
      ? message
          .replaceAll(key, '[redacted]')
          .replace(/sk-ant-[\w-]+/gi, '[redacted]')
          .replace(/[A-Za-z0-9+/]{100,}={0,2}/g, '[data]')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 420)
      : '';
  const id = data?.request_id || response.headers.get('request-id');
  const reason =
    detail ||
    (spendLimit
      ? 'The API spending limit was reached.'
      : response.status === 402
        ? 'API payment required.'
        : '');
  const err = Error(
    label +
      (reason ? ' ' + reason : '') +
      (/^req_[a-zA-Z0-9_-]{1,80}$/.test(id) ? ' (' + id + ')' : ''),
  );
  err.billing = response.status === 402 || spendLimit;
  return err;
}

async function readMessage(response, emit) {
  const content = [];
  let buffer = '',
    partial = '',
    stop;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop();
    for (const event of events) {
      const data = event
        .split(/\r?\n/)
        .filter((s) => s.startsWith('data:'))
        .map((s) => s.slice(5))
        .join('\n');
      if (!data) continue;
      const { type, index, content_block, delta, error } = JSON.parse(data);
      if (type === 'error')
        throw Error(
          error?.type === 'overloaded_error' ? errors[529] : 'The Claude stream failed. Try again.',
        );
      if (type === 'content_block_start') {
        content[index] = content_block;
        if (content_block.type === 'tool_use')
          emit({ type: 'tool_input', id: content_block.id, name: content_block.name });
        partial = '';
      }
      const block = content[index];
      if (type === 'content_block_delta') {
        if (delta.type === 'text_delta') {
          block.text += delta.text;
          emit({ type: 'text', text: delta.text });
        }
        if (delta.type === 'input_json_delta') {
          partial += delta.partial_json;
          if (block.type === 'tool_use')
            emit({ type: 'tool_input', id: block.id, name: block.name, chunk: delta.partial_json });
        }
        // Pass signed reasoning blocks back unmodified for this tool turn.
        if (delta.type === 'thinking_delta') block.thinking += delta.thinking;
        if (delta.type === 'signature_delta') block.signature = delta.signature;
      }
      if (type === 'content_block_stop' && partial) block.input = JSON.parse(partial);
      if (type === 'message_delta') stop = delta.stop_reason;
      if (type === 'message_stop' && stop) return { content, stop };
    }
  }
  throw Error('The connection closed before Claude finished.');
}

export async function sendClaude({
  key,
  sponsored = false,
  model,
  effort,
  prompt,
  documents = [],
  history,
  signal,
  emit,
  tool,
}) {
  if (sponsored ? key : !key) throw Error('Select a Claude connection.');
  const spec = sponsored
    ? null
    : await fetch('./claude-tools.json', { signal }).then((r) => r.json());
  const messages = [];
  // Carry forward the same short conversation as the local adapter. Keep
  // images, tool transcripts and thinking blocks within a single request chain.
  for (const { role, text } of [...history.slice(-10), { role: 'user', text: prompt }]) {
    if (!text || (!messages.length && role !== 'user')) continue;
    if (messages.at(-1)?.role === role) messages.at(-1).content += '\n' + text;
    else messages.push({ role, content: text });
  }
  if (documents.length) {
    const last = messages.at(-1);
    last.content = [...documents, { type: 'text', text: last.content }];
  }
  for (let turn = 0; turn < 10; turn++) {
    signal.throwIfAborted();
    const response = await fetch(sponsored ? '/api/messages' : endpoint, {
      method: 'POST',
      signal,
      credentials: sponsored ? 'same-origin' : 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: sponsored
        ? { 'content-type': 'application/json', 'x-claude-model': model }
        : {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2026-10-21',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
      body: JSON.stringify(
        sponsored
          ? messages
          : {
              ...spec,
              model,
              messages,
              stream: true,
              max_tokens: 12000,
              output_config: { effort },
            },
      ),
    }).catch(() => {
      throw Error(
        sponsored
          ? 'Could not reach the demo server. Try again or use your own API key.'
          : 'Could not reach Anthropic. Check your connection and browser settings.',
      );
    });
    if (!response.ok) {
      if (sponsored && [402, 503].includes(response.status)) {
        const err = Error('Free demo access is unavailable. Use your own API key to continue.');
        err.demoUnavailable = true;
        throw err;
      }
      if (sponsored && response.status === 422)
        throw Error(
          'This model is unavailable on the free demo. Choose another model or use your own API key.',
        );
      if (sponsored && response.status === 401)
        throw Error(
          'Your prototype session expired. Open this site in a new tab to sign in, then try again here.',
        );
      if (sponsored && [403, 404].includes(response.status))
        throw Error('The demo server rejected the request.');
      const err =
        response.status === 400 || (!sponsored && [402, 429].includes(response.status))
          ? await requestError(response, key, sponsored, turn)
          : Error(
              errors[response.status] ||
                'Claude API request failed (HTTP ' + response.status + ').',
            );
      err.status = response.status;
      throw err;
    }
    const { content, stop } = await readMessage(response, emit);
    if (stop === 'end_turn' || stop === 'stop_sequence') return;
    if (stop === 'max_tokens')
      throw Error('Claude reached the output limit. Try a smaller change.');
    if (stop === 'refusal') throw Error('Claude declined this request.');
    const calls = content.filter((block) => block.type === 'tool_use');
    if (stop !== 'tool_use' || !calls.length)
      throw Error('Claude did not finish the request. Please retry.');
    messages.push({ role: 'assistant', content });
    const results = [];
    for (const call of calls) {
      signal.throwIfAborted();
      const result = await tool({ name: call.name, args: call.input, id: call.id });
      // Pause before a tool that needs an approved preview. A fresh turn
      // will inspect the committed state, never replay stale tool arguments.
      if (result.pause) return;
      results.push({
        type: 'tool_result',
        tool_use_id: call.id,
        is_error: result.error,
        content: result.content.map((item) =>
          item.type === 'image'
            ? {
                type: 'image',
                source: { type: 'base64', media_type: item.mimeType, data: item.data },
              }
            : item,
        ),
      });
    }
    messages.push({ role: 'user', content: results });
  }
  throw Error('Stopped after 10 API requests. Review the current result before continuing.');
}
