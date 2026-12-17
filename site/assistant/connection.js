import { configureKey } from '../claude-key.js';
import choices from '../claude-models.json' with { type: 'json' };
import { sendLocal } from './local-chat.js';

const $ = (id) => document.getElementById(id);

export function createConnection({ onChange, update }) {
  let available = false,
    credentials;
  const hosted = document.documentElement.hasAttribute('data-hosted');
  const demoSite = hosted && document.documentElement.hasAttribute('data-demo');
  let demo = null,
    sponsored = false;
  const model = $('aiModel'),
    effort = $('aiEffort');

  function setupChoices(defaultModel = choices.defaultModel) {
    const models = { ...choices.models };
    if (!Object.hasOwn(models, defaultModel)) models[defaultModel] = defaultModel;
    const prefix =
      'bench:' +
      new URL('.', location.href).pathname +
      ':' +
      (sponsored ? 'demo' : hosted ? 'api' : 'cli') +
      ':';
    for (const [select, options, fallback] of [
      [model, models, defaultModel],
      [effort, choices.efforts, choices.defaultEffort],
    ]) {
      for (const [value, label] of Object.entries(options)) {
        select.add(new Option(label + (select === effort ? ' effort' : ''), value));
      }
      const name = prefix + select.id;
      select.value = fallback;
      try {
        const saved = sessionStorage.getItem(name);
        if (saved && Object.hasOwn(options, saved)) select.value = saved;
      } catch {}
      select.onchange = () => {
        try {
          sessionStorage.setItem(name, select.value);
        } catch {}
      };
    }
  }

  function connection(enabled, storage, billingRetry = false) {
    onChange({
      enabled,
      reset: available && !demoSite && !billingRetry,
      abort: demoSite && enabled === false && !sponsored,
    });
    if (demoSite) {
      sponsored = !enabled && !!demo;
      model.replaceChildren();
      effort.replaceChildren();
      setupChoices(sponsored ? demo.model : choices.defaultModel);
      if (sponsored) effort.value = demo.effort;
      $('demoNotice').hidden = !sponsored;
    }
    available = enabled || demoSite;
    const where = {
      device: 'Saved on this device',
      tab: 'This tab only',
      memory: 'Storage blocked · This page only',
    };
    $('aiStatus').textContent = sponsored
      ? 'Free demo'
      : enabled
        ? where[storage]
        : 'Add a key to chat';
    update();
  }

  function start() {
    if (hosted) {
      if (!demoSite) setupChoices();
      credentials = configureKey(connection, demoSite);
      if (demoSite) {
        fetch('/api/demo', {
          cache: 'no-store',
          credentials: 'same-origin',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((info) => {
            if (
              info?.enabled &&
              Object.hasOwn(choices.models, info.model) &&
              Object.hasOwn(choices.efforts, info.effort)
            )
              demo = info;
          })
          .catch(() => {})
          .finally(() => {
            if (!available) connection(!!credentials.get(), credentials.storage());
          });
      } else connection(!!credentials.get(), credentials.storage());
    } else
      fetch('/api/status')
        .then((r) => r.json())
        .then((info) => {
          setupChoices(info.defaultModel);
          available = info.available === true;
          if (info.subscription) {
            $('aiStatus').textContent = 'Claude Code · ' + info.subscription;
            $('aiStatus').title =
              'Local claude -p · Uses your Claude plan. Paid extra usage may apply if enabled in Claude.';
          } else if (!available) {
            $('aiStatus').textContent =
              info.subscription === null
                ? 'Run claude auth login with your Claude plan, then reload.'
                : 'Install Claude Code and sign in to chat.';
          }
          update();
        })
        .catch(() => {
          $('aiStatus').textContent = 'Chat needs the updated local Claude CAD server.';
        });
  }

  function beginTurn() {
    const key = credentials?.get();
    if (hosted && !sponsored && !key) {
      if (demoSite) credentials.offerOwnKey();
      else credentials.show();
      return;
    }
    const settings = { model: model.value, effort: effort.value };

    return async (request) => {
      if (!hosted) return sendLocal({ ...settings, ...request });
      const { sendClaude } = await import('../claude-api.js');
      return sendClaude({ ...settings, key, sponsored, ...request });
    };
  }

  function handleError(err, issue) {
    if (hosted && err.billing) {
      issue.append(' ', $('keyBillingIssue').querySelector('a').cloneNode(true));
      credentials.offerReplacement();
    }
    if (hosted && err.status === 401) credentials.show(err.message);
    if (demoSite && err.demoUnavailable) {
      demo = null;
      connection(false);
      credentials.offerOwnKey();
    }
  }
  return {
    start,
    beginTurn,
    handleError,
    get available() {
      // Hosted visitors can draft before connecting. Only beginTurn can send.
      return hosted || available;
    },
    get sponsored() {
      return sponsored;
    },
  };
}
