const $ = (id) => document.getElementById(id);

export function createEnclosureReview({ viewer, update, record, line, toggle, isBusy, setSource }) {
  let prior,
    undo,
    updatingParams = false;
  const panel = document.querySelector('.casePanel');

  const locked = (value) => {
    for (const el of panel.querySelectorAll('input,button')) el.disabled = value;
    $('caseExport').inert = value;
  };

  $('boardOnly').onchange = () => {
    undo = null;
    update();
  };

  async function preview(v, p, title, signal) {
    const old = v.snapshot();
    setSource(v.inspect().data.source);
    const report = await v.stage(p, signal);
    prior ??= old;
    const next = v.snapshot().program;
    const changes = [
      prior.bare ? 'New design' : 'Revised design',
      next.color,
      report.partNames.join(', '),
      report.operations + ' operations',
    ];
    $('aiTitle').textContent = String(title || 'Enclosure preview').slice(0, 72);
    $('aiDiff').textContent = changes.join(' · ') || 'No parameter changes';
    const closest = report.measurements.find(([, target, gap]) => gap > 0);
    const summary = closest
      ? '\nSmallest positive gap · ' + closest[0] + ' / ' + closest[1] + ' · ' + closest[2] + ' mm'
      : '';
    $('aiFit').textContent =
      report.size.join(' × ') +
      ' mm\n' +
      (report.warnings.join('\n') || 'No intersections detected in measured geometry' + summary);
    $('aiFit').classList.toggle('warn', !!report.warnings.length);
    $('aiIntro').hidden = true;
    update();
    return report;
  }

  function discard() {
    if (!prior) return;
    viewer().restore(prior);
    prior = null;
    update();
    record('Preview discarded.');
  }
  $('aiApply').onclick = () => {
    undo = prior;
    prior = null;
    update();
    record('Applied ' + $('aiTitle').textContent + '.');
  };
  $('aiDiscard').onclick = discard;

  $('aiUndo').onclick = () => {
    if (!undo) return;
    viewer().restore(undo);
    undo = null;
    update();
    record('Restored the previous design.');
  };
  for (const event of ['input', 'click'])
    panel.addEventListener(event, (e) => {
      if (!isBusy() && !prior && undo && e.target.closest('input,button')) {
        undo = null;
        update();
      }
    });
  $('caseParams').onchange = async (e) => {
    const field = e.target;
    if (!field.dataset.param || isBusy() || prior) return;
    const v = viewer(),
      p = v.inspect().program,
      key = field.dataset.param;
    const old = p.params[key];
    if (!Number.isFinite(field.valueAsNumber)) {
      field.value = old;
      return;
    }
    p.params[key] = field.valueAsNumber;
    updatingParams = true;
    update();
    locked(true);
    try {
      await preview(v, p, 'Adjust ' + key);
      toggle(true);
      record(key + ' changed from ' + old + ' to ' + p.params[key] + '.');
    } catch (err) {
      field.value = old;
      toggle(true);
      line(err.message, 'issue');
    } finally {
      updatingParams = false;
      update();
    }
  };
  const design = $('cadSource'),
    script = $('cadScript'),
    dialog = $('caseCode');
  let editJob;

  function readDesign() {
    const p = JSON.parse(design.value);
    if (!p || Array.isArray(p) || typeof p !== 'object') throw Error('Expected a CAD object.');
    if (!script.hidden) {
      if (script.value.trim()) p.script = script.value;
      else delete p.script;
    }
    return p;
  }

  function displayCode(p, js) {
    design.value = JSON.stringify(p, null, 2);
    script.value = p.script || '';
    design.hidden = js;
    script.hidden = !js;
    $('cadJsonTab').setAttribute('aria-pressed', String(!js));
    $('cadJsTab').setAttribute('aria-pressed', String(js));

    $('cadError').textContent = '';
  }

  function showCode() {
    const state = viewer().inspect();
    displayCode(state.program || { color: 'porcelain', params: {}, script: '' }, true);
    $('cadHelp').textContent =
      state.syntax.script + '\n\nCurrent board\n' + JSON.stringify(state.geometry);
    dialog.showModal();
    (script.hidden ? design : script).focus();
  }
  for (const id of ['cadJsonTab', 'cadJsTab'])
    $(id).onclick = () => {
      try {
        const p = readDesign();
        displayCode(p, id !== 'cadJsonTab');
        (script.hidden ? design : script).focus();
      } catch (err) {
        $('cadError').textContent = err.message;
      }
    };
  script.onkeydown = (e) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      script.setRangeText('  ', script.selectionStart, script.selectionEnd, 'end');
    }
  };
  $('aiEdit').onclick = $('editCode').onclick = showCode;
  $('closeCode').onclick = () => dialog.close();
  dialog.onclose = () => editJob?.abort();
  $('previewCode').onclick = async () => {
    if (editJob) {
      editJob.abort();
      return;
    }
    editJob = new AbortController();
    $('cadError').textContent = '';
    $('previewCode').textContent = 'Cancel build';
    for (const el of [script, design, ...dialog.querySelectorAll('.codeTools button')])
      el.disabled = true;
    try {
      const result = await preview(viewer(), readDesign(), 'Source edit', editJob.signal);
      dialog.close();
      toggle(true);
      record(
        'Built locally · ' +
          result.operations +
          ' operations · ' +
          result.triangles.toLocaleString() +
          ' triangles',
      );
      line(
        result.measurements.length +
          ' distances checked against the PCB, component bounds and other parts. Verify openings and button travel separately.',
        'note',
      );
    } catch (err) {
      $('cadError').textContent = err.message;
    } finally {
      editJob = null;
      $('previewCode').textContent = 'Preview';
      for (const el of [script, design, ...dialog.querySelectorAll('.codeTools button')])
        el.disabled = false;
    }
  };
  $('saveCode').onclick = () => {
    try {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(readDesign(), null, 2)], { type: 'application/json' }),
      );
      a.download = 'Bench-01-case.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (err) {
      $('cadError').textContent = err.message;
    }
  };

  return {
    preview,
    discard,
    locked,
    get pending() {
      return !!prior;
    },
    get canUndo() {
      return !!undo;
    },
    get updatingParams() {
      return updatingParams;
    },
    clearUndo() {
      undo = null;
    },
  };
}
