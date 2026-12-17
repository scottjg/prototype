const $ = (id) => document.getElementById(id);
const oledPrompt =
  'Use both datasheets to add the four-pin I²C version of this OLED. Generate its footprint, 3D model and SSD1306 simulation. Make room by extending the PCB if needed. Wire and route it to spare GPIOs, keeping the other controls working. Update the firmware to draw a cow and check the simulated display. If there’s already a case, adapt it to fit the updated board. Otherwise, design a new two-piece case. In either case, add a window over the screen.';

export function walkthrough(attachment) {
  const panel = $('walkthrough'),
    toggle = $('guideToggle'),
    mechanical = $('mechanical'),
    resume = $('guideContinue');
  const pages = [...$('guidePages').children],
    steps = [...panel.querySelectorAll('.guideSteps button')];
  const input = $('aiInput'),
    scroll = $('conversation');
  let step = 0,
    continuing = false,
    hasReply = false,
    blocked = false,
    pending,
    lastDraft;
  function cancelLoad() {
    pending?.abort();
    pending = null;
  }
  function controls() {
    toggle.disabled = blocked;
    resume.hidden = blocked || !continuing || !hasReply || !panel.hidden;
    if (resume.hidden) return;
    const finishHere = step === 2 && !mechanical.hidden;
    resume
      .querySelector('path')
      .setAttribute('d', finishHere ? 'M3 10l5 5 9-10' : 'M3 10h14m-6-6 6 6-6 6');
    if (step === 2) {
      $('guideProgress').textContent = finishHere
        ? 'Step 3 of 3 · OLED display'
        : 'Finish the guide';
      $('guideDestination').textContent = finishHere
        ? 'Finish guide'
        : 'Check the case in Mechanical';
    } else {
      $('guideProgress').textContent = `Continue guide · Step ${step + 2} of ${pages.length}`;
      $('guideDestination').textContent = step === 0 ? 'Design a case' : 'Add an OLED display';
    }
  }
  // KiCad may finish switching views asynchronously after reading the board.
  new MutationObserver(controls).observe(mechanical, { attributeFilter: ['hidden'] });
  function show(open) {
    cancelLoad();
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    controls();
    scroll.scrollTop = open ? 0 : scroll.scrollHeight;
  }
  function visit(index, navigate = true) {
    step = index;
    pages.forEach((page, i) => {
      page.hidden = i !== step;
      if (i === step) steps[i].setAttribute('aria-current', 'step');
      else steps[i].removeAttribute('aria-current');
    });
    $('guideBack').textContent = step ? '← Back' : 'Skip guide';
    $('guideNext').textContent = ['Mechanical →', 'OLED display →', 'Finish guide'][step];
    show(true);
    pages[step].querySelector('.guideCopy').scrollTop = 0;
    if (navigate) $(step === 1 ? 'mechTab' : 'simTab').click();
  }
  function dismiss() {
    continuing = false;
    show(false);
  }
  toggle.onclick = () => (panel.hidden ? visit(step) : dismiss());
  steps.forEach((button, i) => (button.onclick = () => visit(i)));
  $('guideBack').onclick = () => (step ? visit(step - 1) : dismiss());
  $('guideNext').onclick = () => (step < 2 ? visit(step + 1) : dismiss());
  resume.onclick = () => {
    if (step === 2) {
      dismiss();
      if (mechanical.hidden) $('mechTab').click();
    } else visit(step + 1);
  };
  // Follow manual workspace navigation while reading the first two steps.
  // The OLED step itself uses both views.
  for (const [i, id] of ['simTab', 'mechTab'].entries()) {
    $(id).addEventListener('click', () => {
      if (!panel.hidden && step !== 2 && step !== i) visit(i, false);
    });
  }
  for (const link of panel.querySelectorAll('[data-target]')) {
    link.onclick = () => {
      const target = $(link.dataset.target);
      target.click();
      if (!target.closest('.views')) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
  }
  async function loadPDF(link, signal) {
    const name = link.pathname.split('/').pop();
    const response = await fetch(link.href, { signal });
    if (!response.ok) throw Error();
    const blob = await response.blob();
    if ((await blob.slice(0, 5).text()) !== '%PDF-') throw Error();
    return new File([blob], name, { type: 'application/pdf', lastModified: 0 });
  }
  for (const [i, button] of [...panel.querySelectorAll('.guidePrompt')].entries()) {
    button.onclick = async () => {
      if (blocked || pending) return;
      const original = input.value;
      if (
        original.trim() &&
        original !== lastDraft &&
        !confirm('Replace your draft with the suggested prompt?')
      )
        return;
      if (i === 2) {
        const job = (pending = new AbortController());
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        try {
          const files = await Promise.all(
            [...panel.querySelectorAll('.guideFiles a')].map((a) => loadPDF(a, job.signal)),
          );
          if (job.signal.aborted || input.value !== original || !attachment.addExamples(files))
            return;
        } catch {
          if (!job.signal.aborted) {
            $('pdfError').textContent =
              'Could not load the datasheets. Open both PDFs above and attach them with the paperclip.';
            $('pdfError').hidden = false;
          }
          return;
        } finally {
          if (pending === job) pending = null;
          button.disabled = false;
          button.removeAttribute('aria-busy');
        }
      } else attachment.removeExamples();
      lastDraft = input.value = i === 2 ? oledPrompt : button.lastChild.textContent;
      input.dispatchEvent(new Event('input'));
      input.focus({ preventScroll: true });
      input.scrollTop = 0;
    };
  }
  // Special example URLs retain their context-specific prompts.
  show(!new URLSearchParams(location.search).has('demo'));
  return {
    submitted() {
      continuing ||= !panel.hidden;
      hasReply = false;
      show(false);
    },
    replied() {
      hasReply = true;
    },
    update(locked) {
      blocked = locked;
      if (blocked && !panel.hidden) show(false);
      else controls();
    },
    reset() {
      dismiss();
      step = 0;
      lastDraft = null;
    },
  };
}
