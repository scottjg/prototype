// Storage is origin-wide (including other Pages projects). Scope the names
// to this project, and keep device persistence opt-in.
const $ = (id) => document.getElementById(id);
const slot = 'bench:' + new URL('.', location.href).pathname + ':claude-key';
function read(store) {
  try {
    return window[store].getItem(slot);
  } catch {
    return null;
  }
}
function write(store, value) {
  try {
    if (value) window[store].setItem(slot, value);
    else window[store].removeItem(slot);
    return true;
  } catch {
    return false;
  }
}
export function configureKey(onChange, optional = false) {
  const dialog = $('apiDialog'),
    field = $('apiKey'),
    remember = $('keyRemember'),
    error = $('keyError');
  const temporary = read('sessionStorage');
  let key = temporary || read('localStorage') || '';
  let storage = key && !temporary ? 'device' : 'tab';
  let billing = false;
  function show(message, mode) {
    const fallback = mode === 'demo';
    billing = mode === 'billing' && !!key;
    field.value = '';
    remember.checked = storage === 'device';
    error.hidden = true;
    if (message) fail(message);
    $('keyOptions').hidden = !key && !optional;
    $('keyForget').hidden = !key;
    $('keyTitle').textContent = billing
      ? 'Use a different API key?'
      : fallback
        ? 'Use your own API key?'
        : key
          ? 'Manage Claude API key'
          : 'Connect Claude';
    $('keyIntro').hidden = fallback || billing;
    $('keyBillingIssue').hidden = !billing;
    $('keyFallback').hidden = !fallback;
    $('keyCancel').textContent = fallback
      ? 'Keep editing without chat'
      : billing
        ? 'Keep current key'
        : 'Cancel';
    $('keySubmit').textContent = key ? 'Replace key' : 'Use API key';
    $('keyLabel').textContent = key ? 'New API key' : 'Anthropic API key';
    $('keyInfo').textContent = {
      device: 'Saved on this device.',
      tab: 'Saved for this tab.',
      memory: 'Browser storage is blocked. The key is in memory until you reload.',
    }[storage];
    $('keyInfo').hidden = !key;
    dialog.showModal();
  }
  function dismiss() {
    field.value = '';
    dialog.close();
  }
  function fail(text) {
    error.hidden = false;
    error.textContent = text;
  }
  function change(next, persist) {
    if (
      (storage === 'device' && !write('localStorage', null)) ||
      (read('sessionStorage') && !write('sessionStorage', null))
    ) {
      fail('Browser storage is blocked. Clear this site’s data in your browser settings.');
      return;
    }
    key = next;
    storage = 'tab';
    if (next) {
      if (persist && write('localStorage', next)) storage = 'device';
      else if (!write('sessionStorage', next)) storage = 'memory';
    }
    if (key || optional) dismiss();
    else show();
    onChange(!!key, storage, billing && !!key);
  }
  $('keyForm').onsubmit = (e) => {
    e.preventDefault();
    const next = field.value.trim();
    if (!/^sk-ant-[!-~]{12,}$/.test(next)) {
      fail('Enter an Anthropic API key starting with sk-ant-.');
      field.focus();
      return;
    }
    change(next, remember.checked);
  };
  $('keyForget').onclick = () => change('', false);
  if (optional) {
    $('demoLogout').hidden = false;
    $('demoLogout').onsubmit = (event) => {
      if (
        !confirm(
          'Sign out and close this workspace? Unsaved edits will be lost and your saved API key will be removed.',
        )
      ) {
        event.preventDefault();
        return;
      }
      write('sessionStorage', null);
      write('localStorage', null);
      key = '';
    };
  }
  $('keyCancel').onclick = dismiss;
  dialog.oncancel = (e) => {
    e.preventDefault();
    if (key || optional) dismiss();
  };
  window.addEventListener('storage', (event) => {
    if (
      storage !== 'device' ||
      (event.key !== slot && event.key !== null) ||
      read('localStorage') === key
    )
      return;
    // Another tab removed or replaced the key. Never switch accounts mid-turn.
    key = '';
    storage = 'tab';
    if (optional) dismiss();
    else show();
    onChange(false, storage);
  });
  $('useOwnKey').onclick = $('keySettings').onclick = () => show();
  $('keySettings').hidden = false;
  if (!key && !optional) show();
  return {
    show,
    offerOwnKey: () => show(null, 'demo'),
    offerReplacement: () => show(null, 'billing'),
    get: () => key,
    storage: () => storage,
  };
}
