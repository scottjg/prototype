import { controlsOf, defaultButton } from '../controls.mjs';

const $ = (id) => document.getElementById(id);

// Format only emphasis and code, treating all other model output as text.
export function format(node) {
  if (!node) return;
  const raw = node.textContent.replace(/^[-*] /gm, '• ');
  node.replaceChildren();
  for (const token of raw.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)) {
    const n =
      token.startsWith('**') && token.endsWith('**')
        ? 2
        : token.startsWith('`') && token.endsWith('`')
          ? 1
          : 0;
    if (!n) node.append(token);
    else {
      const el = document.createElement(n === 2 ? 'strong' : 'code');
      el.textContent = token.slice(n, -n);
      node.append(el);
    }
  }
}

export function createSidebar({
  current,
  context,
  viewer,
  hasTrial,
  guide,
  attachment,
  input,
  enclosure,
}) {
  const model = $('aiModel'),
    effort = $('aiEffort');
  const debugButton = $('debugLed'),
    debugPrompt = debugButton.textContent;

  return function render({ busy, applying, pendingEdit, available, sponsored, firmwareResume }) {
    const { pending: reviewingCase, canUndo, updatingParams, locked } = enclosure;
    const revB = current()?.variant === 'B';
    const data = current()?.data;
    const buttonRef = defaultButton(data?.controls),
      led = controlsOf(data?.controls, 'led')[0]?.[0];
    debugButton.textContent = !buttonRef
      ? 'Inspect the simulator and explain which inputs and outputs are available.'
      : revB
        ? debugPrompt
        : !led || Object.keys(data.devices).length > 1
          ? 'Press ' + buttonRef + ' and explain which outputs changed on the modeled parts.'
          : 'Press ' + buttonRef + ' and check whether the LED matches what the firmware reports.';
    for (const id of ['moveLed', 'routeLed']) $(id).hidden = !led;
    if (led) {
      $('moveLed').textContent = 'Move ' + led + ' 3 mm to the right in KiCad.';
      $('routeLed').textContent =
        'Move ' +
        led +
        ' 3 mm to the right and reroute its signal trace. Check the result in KiCad.';
    }
    const reviewing =
      busy || applying || !!pendingEdit || reviewingCase || hasTrial() || updatingParams;
    guide.update(reviewing);
    $('regenerate').disabled = reviewing || !available;
    $('aiSend').hidden = busy;
    $('aiStop').hidden = !busy;
    $('aiSend').disabled = updatingParams || !!pendingEdit || !available || !input.value.trim();
    $('keySettings').disabled = $('useOwnKey').disabled = busy || applying;
    model.disabled = busy || !available;
    effort.disabled = model.disabled || sponsored;
    $('newChat').disabled = updatingParams || busy || reviewingCase || hasTrial() || !!pendingEdit;
    $('boardOnly').disabled = $('newChat').disabled || !viewer();
    const ready = !busy && !applying;
    const label = !ready
      ? 'Claude is working'
      : pendingEdit?.sheet
        ? 'Review schematic'
        : pendingEdit
          ? 'Review PCB'
          : hasTrial()
            ? 'Review firmware'
            : reviewingCase
              ? 'Review design'
              : 'Ask Claude';
    $('askClaude').querySelector('span').textContent = label;
    $('askClaude').title = label;
    $('askClaude').setAttribute('aria-label', label);
    $('editCode').inert = busy || updatingParams || !!pendingEdit;
    attachment.disabled = busy || !!pendingEdit;
    $('inspectFootprint').hidden = !pendingEdit?.addition?.spec;
    if (ready && pendingEdit && $('moveReview').hidden) {
      $('moveReview').querySelector('.reviewBody').scrollTop = 0;
      $('routeCode').open = false;
    }
    // Keep the in-progress card until KiCad confirms the user's Apply.
    $('moveReview').hidden = busy || !pendingEdit;
    $('moveMap').hidden =
      !!pendingEdit?.sheet ||
      !!pendingEdit?.removal ||
      !!(pendingEdit?.sync && !pendingEdit.layout);
    $('moveReview').classList.toggle('drawing', $('moveMap').hidden);
    $('moveReview').querySelector('.reviewHead span').textContent = pendingEdit?.sheet
      ? 'Schematic'
      : 'PCB preview';
    $('moveApply').disabled = $('moveDiscard').disabled = busy || applying;
    $('moveApply').textContent = applying
      ? 'Applying…'
      : pendingEdit?.sheet
        ? 'Apply schematic'
        : pendingEdit?.sync
          ? 'Apply PCB'
          : 'Apply in KiCad';
    const next = $('moveNext');
    next.hidden = !pendingEdit?.resume;
    next.textContent = pendingEdit?.resume
      ? 'Claude will continue after approval · ' + pendingEdit.resume.next
      : '';
    // Tools can still be checking or replacing a preview. Only present
    // review actions when the turn has finished and the proposal is stable.
    $('fwReview').hidden = !ready || !hasTrial();
    $('fwNext').hidden = !firmwareResume;
    $('fwNext').textContent = firmwareResume ? 'After approval · ' + firmwareResume.next : '';
    $('fwApply').textContent = firmwareResume ? 'Apply & continue' : 'Apply firmware';
    $('aiReview').hidden = !ready || !reviewingCase;
    $('aiUndoRow').hidden = !canUndo || reviewingCase || !!pendingEdit;
    for (const id of [
      'fwApply',
      'fwDiscard',
      'aiApply',
      'aiDiscard',
      'aiEdit',
      'aiUndo',
      'previewCode',
    ])
      $(id).disabled = busy;
    locked(reviewingCase || busy || updatingParams || !!pendingEdit);
    document.body.classList.toggle('reviewing', reviewingCase);
    $('aiContext').textContent = context();
  };
}
