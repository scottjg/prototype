import { toolActivity } from './tool-activity.js';
import { attachPDF } from './attachments.js';
import { walkthrough } from './walkthrough.js';
import { reviewFootprint } from './footprint-review.js';
import { createEnclosureReview } from './assistant/enclosure.js';
import { format, createSidebar } from './assistant/sidebar.js';
import { applyPCB, preparePCB } from './assistant/pcb-review.js';
import {
  captions,
  createToolHandlers,
  runTool,
  needsFirmwareApproval,
  isEnclosureTool,
} from './assistant/tools.js';
import { createConnection } from './assistant/connection.js';

const $ = (id) => document.getElementById(id);

export function attachAssistant(workspace) {
  const {
    sheet,
    context,
    openDesign,
    openPCB,
    viewer,
    current,
    simulator,
    latestPCB,
    matchesPCB,
    hasTrial,
    reviewFirmware,
  } = workspace;
  const rail = $('assistant'),
    input = $('aiInput'),
    log = $('aiLog'),
    conversation = $('conversation');

  const attachment = attachPDF(input);
  const guide = walkthrough(attachment);

  const footprint = { draft: null };
  $('inspectFootprint').onclick = () => reviewFootprint(footprint.draft);

  let pendingEdit,
    firmwareResume,
    applying = false;

  let busy = false,
    controller,
    source,
    bound = false;
  const history = [];

  const connection = createConnection({ onChange: connectionChanged, update });
  let follow = true;
  conversation.addEventListener('scroll', () => {
    follow = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 32;
  });
  const scroll = () => {
    if (follow) conversation.scrollTop = conversation.scrollHeight;
  };

  function line(text, kind = '') {
    const node = document.createElement('div');
    node.className = kind;
    node.textContent = text;
    log.append(node);
    scroll();
    return node;
  }

  function toggle(open) {
    rail.hidden = !open;
    document.body.classList.toggle('chatOpen', open);
    $('askClaude').setAttribute('aria-expanded', String(open));
    if (open) {
      $('aiContext').textContent = context();
      scroll();
      if (connection.available) input.focus({ preventScroll: true });
    }
    window.dispatchEvent(new Event('resize'));
  }

  const setSource = (value) => {
    source = value;
  };
  const enclosure = createEnclosureReview({
    viewer,
    update,
    record,
    line,
    toggle,
    isBusy: () => busy,
    setSource,
  });
  const render = createSidebar({
    current,
    context,
    viewer,
    hasTrial,
    guide,
    attachment,
    input,
    enclosure,
  });

  function update() {
    const { available, sponsored } = connection;
    render({ busy, applying, pendingEdit, available, sponsored, firmwareResume });
  }
  $('askClaude').onclick = $('generateCase').onclick = () => toggle(true);

  $('aiClose').onclick = () => toggle(false);
  $('newChat').onclick = () => {
    guide.reset();
    history.length = 0;
    attachment.clear();
    footprint.draft = null;
    log.replaceChildren();
    $('aiIntro').hidden = false;
    input.value = '';
    update();
  };
  for (const btn of document.querySelectorAll('#aiIntro button'))
    btn.onclick = () => {
      input.value = btn.textContent;
      input.focus();
      update();
    };
  input.oninput = update;
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!busy && connection.available && input.value.trim()) $('aiComposer').requestSubmit();
    }
  };

  function record(text) {
    line(text, 'note');
    history.push({ role: 'user', text: '[Claude CAD event] ' + text });
  }

  async function previewSync(mode, status, signal) {
    const { proposal, report } = await preparePCB(sheet, mode, status, signal);
    pendingEdit = proposal;
    return report;
  }

  async function continueToPCB(mode, resume) {
    const status = line('Preparing PCB from the approved schematic…', 'tool waiting');
    busy = true;
    controller = new AbortController();
    update();
    try {
      const report = await previewSync(mode, status, controller.signal);
      pendingEdit.resume = resume;
      status.className = 'tool';
      record(
        'PCB preview ready. ' +
          (report.moves
            ? report.moves.length + ' moves, ' + report.routed.length + ' routes. '
            : '') +
          report.unrouted +
          ' unrouted. Review before applying.',
      );
    } catch (err) {
      status.className = 'issue';
      status.textContent =
        (controller.signal.aborted ? 'Stopped.' : err.message) +
        ' Schematic applied. PCB unchanged.';
      history.push({ role: 'user', text: '[Claude CAD event] ' + status.textContent });
      // Re-read the live editors and stage a new preview, without replaying
      // the approved schematic script or asking the model to recreate it.
      const retry = document.createElement('button');
      retry.id = 'retryPCB';
      retry.className = 'quiet';
      retry.textContent = 'Retry PCB update';
      retry.onclick = async () => {
        if (
          busy ||
          applying ||
          pendingEdit ||
          enclosure.updatingParams ||
          enclosure.pending ||
          hasTrial() ||
          !retry.isConnected
        )
          return;
        retry.remove();
        applying = true;
        follow = true;
        try {
          await continueToPCB(mode, resume);
        } finally {
          applying = false;
          update();
          scroll();
        }
      };
      status.append(retry);
    } finally {
      busy = false;
      controller = null;
    }
  }
  $('moveDiscard').onclick = () => {
    pendingEdit?.sheet?.finish(false);
    pendingEdit?.sync?.finish(false);
    const what = pendingEdit?.sheet ? 'schematic' : 'PCB';
    const message = pendingEdit?.sync
      ? 'Discarded PCB update. The schematic is unchanged. Ask me to update the PCB to try again.'
      : 'Discarded ' + what + ' edit. KiCad is unchanged.';
    pendingEdit = null;
    update();
    record(message);
  };
  $('moveApply').onclick = async () => {
    if (!pendingEdit || busy || applying) return;
    applying = true;
    update();
    const proposal = pendingEdit;
    let approved = false;
    try {
      if (proposal.sheet) {
        proposal.sheet.finish(true);
        pendingEdit = null;
        record('Applied schematic changes.');
        if (proposal.pcb !== 'none') {
          await continueToPCB(proposal.pcb, proposal.resume);
        } else approved = true;
        return;
      }

      const message = await applyPCB(proposal, openPCB, () => proposal === pendingEdit);
      approved = true;
      record(message);
    } catch (err) {
      line(err.message, 'issue');
    } finally {
      if (pendingEdit === proposal) pendingEdit = null;
      applying = false;
      update();
      scroll();
      if (approved && proposal.resume && !pendingEdit && connection.available)
        ask(proposal.resume.goal, proposal.resume);
    }
  };
  for (const apply of [true, false])
    $('fw' + (apply ? 'Apply' : 'Discard')).onclick = () => {
      if (busy || applying || !reviewFirmware(apply)) return;
      const next = firmwareResume;
      firmwareResume = null;
      record(
        apply
          ? 'Applied firmware preview.'
          : 'Discarded firmware preview. Previous build restored.',
      );
      update();
      scroll();
      if (apply && next && connection.available) ask(next.goal, next);
    };

  function stop() {
    // A chat tool may have opened a preview before Claude finished replying.
    firmwareResume = null;
    if (controller && pendingEdit?.sync) {
      pendingEdit.sync.finish(false);
      pendingEdit = null;
    }
    controller?.abort();
  }
  $('aiStop').onclick = stop;

  async function ask(prompt, resume) {
    const send = connection.beginTurn();
    if (!send) return;
    $('retryPCB')?.remove();
    guide.submitted();
    busy = true;
    controller = new AbortController();
    const { signal } = controller;
    $('aiIntro').hidden = true;
    const pdfs = resume ? [] : attachment.files;
    if (pdfs.length) footprint.draft = null;

    const handlers = createToolHandlers({
      workspace,
      previewSync,
      propose: (proposal) => {
        pendingEdit = proposal;
      },
      previewOpen: () => enclosure.pending || hasTrial(),
      attachment,
      line,
      footprint,
      setSource,
      enclosure,
      matchesBoard: (data) => matchesPCB(source, data),
    });
    follow = true;
    const activity = toolActivity(log, scroll);
    if (!resume) {
      input.value = '';
      line([...pdfs.map((file) => file.name), prompt].join('\n'), 'human');
    }
    let waiting = line(
      resume ? 'Continuing after approval…' : 'Checking workspace…',
      'tool waiting',
    );
    update();
    let documents,
      block = null,
      answer = '',
      phase = 'Claude is working',
      continuation;
    const plan = (next) => ({
      goal: prompt,
      next: next.trim().slice(0, 240),
      documents,
      count: (resume?.count ?? 0) + 1,
    });
    // Approval may take minutes. End the API turn and keep only this request's
    // context in memory, never an outstanding tool call or a synthetic user turn.
    const request = resume
      ? 'Continue the original request after the approved changes recorded above. Check current state first. Complete only remaining requested work.'
      : prompt;
    const contextHistory = resume
      ? [
          ...history.slice(-8),
          { role: 'user', text: 'Original request: ' + prompt },
          { role: 'assistant', text: 'Pending plan before approval: ' + resume.next },
        ]
      : history;
    const started = performance.now();
    const tick = () => {
      activity.tick();
      if (waiting?.isConnected)
        waiting.textContent =
          phase + ' · ' + Math.floor((performance.now() - started) / 1000) + 's';
    };
    const timer = setInterval(tick, 1000);
    try {
      if (resume) documents = resume.documents;
      if (pdfs.length)
        documents = await Promise.all(pdfs.map((pdf) => attachment.encode(pdf, signal)));
      simulator.begin();
      const data = !$('pcbWorkspace').hidden
        ? (await openPCB(signal)).snapshot(false)
        : $('mechanical').hidden
          ? (latestPCB() ?? current()?.data)
          : (await openDesign()).inspect().data;
      if (!data) throw Error('Wait for the board to load.');
      signal.throwIfAborted();
      source = data.source;
      bound = true;
      $('aiContext').textContent = context();
      waiting.textContent = 'Claude is working…';
      function emit(ev) {
        if (ev.type === 'tool_input' && Object.hasOwn(captions, ev.name)) {
          if (deferForFirmware(ev.name)) return;
          if (block) {
            format(block);
            block = null;
          }
          waiting.remove();
          activity.input(ev);
        }
        if (ev.type === 'text') {
          waiting.remove();
          block ??= line('', 'reply');
          block.textContent += ev.text;
          answer += ev.text;
          scroll();
        }
        if (ev.type === 'error') throw Error(ev.text);
        if (ev.type === 'done' && !answer && ev.text) {
          answer = ev.text;
          line(answer);
        }
      }

      function deferForFirmware(name) {
        return hasTrial() && needsFirmwareApproval(name);
      }

      async function execute(ev) {
        signal.throwIfAborted();
        format(block);
        block = null;
        waiting.remove();
        if (deferForFirmware(ev.name)) {
          const cad = isEnclosureTool(ev.name);
          continuation ??= plan(
            cad ? 'Finish the requested enclosure work.' : 'Finish the remaining board changes.',
          );
          activity.defer();
          return { pause: true };
        }
        const step = activity.begin(
          ev,
          Object.hasOwn(captions, ev.name) ? captions[ev.name] : ev.name,
        );
        const { next_step, ...args } = ev.args || {};
        const previous = pendingEdit;

        const result = await runTool(
          handlers,
          { name: ev.name, args, signal, step },
          pendingEdit,
          update,
        );
        const built = !result.error && ev.name === 'build_firmware' && hasTrial();
        if (built) firmwareResume = null;
        if (
          (built || (!previous && pendingEdit)) &&
          typeof next_step === 'string' &&
          next_step.trim()
        ) {
          continuation = plan(next_step);
        }
        phase = hasTrial()
          ? 'Checking the firmware preview…'
          : pendingEdit
            ? 'Preparing changes for review…'
            : ev.name === 'build_enclosure'
              ? 'Reviewing build results'
              : 'Claude is working';
        if (!activity.active) {
          waiting = line('', 'tool waiting');
          tick();
        }
        return result;
      }

      await send({
        documents,
        prompt: request,
        history: contextHistory,
        signal,
        emit,
        tool: execute,
      });
      signal.throwIfAborted();
      format(block);
      if (pdfs.length) attachment.clear();
      if (!resume) history.push({ role: 'user', text: prompt });
      history.push({ role: 'assistant', text: answer.slice(-2300) });
      guide.replied();
      if (continuation) {
        if (continuation.count > 8)
          line(
            'Reached the automatic continuation limit. Send a new message for further work.',
            'note',
          );
        else if (pendingEdit) pendingEdit.resume = continuation;
        else if (hasTrial()) firmwareResume = continuation;
      }
    } catch (err) {
      if (signal.aborted) line('Stopped.', 'note');
      else {
        const issue = line(err.message, 'issue');
        if (!resume && !input.value) input.value = prompt;
        connection.handleError(err, issue);
      }
    } finally {
      activity.stop();
      clearInterval(timer);
      waiting?.remove();
      controller = null;
      busy = false;
      bound = false;
      update();
      scroll();
    }
  }
  $('aiComposer').onsubmit = (e) => {
    e.preventDefault();
    if (
      connection.available &&
      !busy &&
      !pendingEdit &&
      !enclosure.updatingParams &&
      input.value.trim()
    )
      ask(input.value.trim());
  };

  function boardChanged(data) {
    $('retryPCB')?.remove();
    if (source && !matchesPCB(source, data)) {
      if (pendingEdit && !applying) {
        if (pendingEdit.sheet && sheet().active()) pendingEdit.sheet.finish(false);
        pendingEdit.sync?.finish(false);
        pendingEdit = null;
        record('Board changed. Cleared the proposal.');
      }
      firmwareResume = null;
      if (bound) stop();

      enclosure.discard();
      enclosure.clearUndo();
      source = null;
    }
    update();
  }

  function connectionChanged({ enabled, reset, abort }) {
    firmwareResume = null;
    $('retryPCB')?.remove();
    // Never resume a pending approval on a different billing account.
    if (pendingEdit) delete pendingEdit.resume;

    if (reset) {
      stop();
      history.length = 0;
      attachment.clear();
      footprint.draft = null;
      log.replaceChildren();
      $('aiIntro').hidden = enclosure.pending || hasTrial();
      if (!enabled) input.value = '';
    }

    if (abort && busy) controller?.abort();
  }
  connection.start();
  update();

  function generateProgram(ref) {
    toggle(true);
    const prompt =
      'Generate fresh JavaScript for ' +
      ref +
      ' from the physical package, pad functions, wiring and any attached datasheet. Do not read the old program. Keep geometry and firmware unchanged. Show me the new program for review.';
    input.value = input.value.trim() ? input.value.trim() + '\n' + prompt : prompt;
    input.dispatchEvent(new Event('input'));
    input.focus();
    update();
  }
  return { boardChanged, generateProgram };
}
