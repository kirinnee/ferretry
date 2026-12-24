import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type LoginEnvironment, QUOTA_KEY_REFUSED_NOTE } from '../../../contract/index.ts';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';

// "Add key" ends at a box: a login's page asks for the key it lacks, its name already filled in, and files it in the Vault.

const KEY = 'SENTINEL-made-up-words';
const LIST = 'GET /v1/logins';
const HELD = 'GET /v1/secrets';
const FILE = 'POST /v1/secrets';
const NOW = Date.parse('2026-10-13T08:00:00.000Z');
const held = (...names: string[]) => ({
  v: 1,
  health: 'ready',
  secrets: names.map(name => ({ name, createdAt: '2026-10-13T07:00:00.000Z', updatedAt: '2026-10-13T07:00:00.000Z' })),
  references: [],
});

const environment = (missingSecrets: string[], preset = true): LoginEnvironment => ({
  ...(preset ? { preset: { id: 'zai-glm', label: 'GLM / Z.ai', docs: 'https://docs.example.test' } } : {}),
  variables: [
    { name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['GLM_WORK'], set: missingSecrets.length === 0 },
  ],
  quotaSource: 'zai-coding-plan',
  missingSecrets,
  test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
});
const glm = (missing: string[], preset = true) =>
  login({
    id: 'glm-env',
    store: 'environment',
    email: undefined,
    environment: environment(missing, preset),
    ...(missing.length === 0
      ? {}
      : {
          status: {
            word: 'needs_sign_in',
            label: 'Needs a key',
            reason: 'not_signed_in',
            explanation: 'A secret this login names is not stored yet.',
            lastCheckInconclusive: false,
          },
        }),
  });

/** The key is stored, and what its provider answered when its usage was asked. */
const answered = (note: string) => {
  const base = glm([]);
  return {
    ...base,
    status: { ...base.status, word: 'ready' as const, label: 'Ready' },
    usage: {
      fiveHour: {},
      weekly: {},
      provider: {
        source: 'zai-coding-plan' as const,
        via: 'unknown' as const,
        windows: [],
        exhausted: false,
        unverified: false,
        note,
        at: '2026-10-13T07:59:00.000Z' as never,
      },
    },
  };
};

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

/** Opens the login's page the way "Add key" does and answers what its page holds. */
const page = async (routes: Record<string, unknown>, calls: Call[] = []) => {
  const view = await mount(<SignInsTab client={scripted(routes, calls)} now={() => NOW} />);
  await until(() => view.container.querySelector('[data-login-row="glm-env"]') !== null, 'the row');
  const row = must(view.container.querySelector<HTMLElement>('[data-login-row="glm-env"]'), 'the row');
  await interact(() => row.click());
  const c = view.container;
  const paste = (text: string, name = 'GLM_WORK') =>
    typeInto(must(c.querySelector<HTMLInputElement>(`[data-login-missing-key="${name}"] input`), 'the key box'), text);
  const button = () =>
    must(c.querySelector<HTMLButtonElement>('[data-login-missing-key] [data-change-submit]'), 'Save key');
  return { view, c, paste, button, save: () => interact(() => button().click()) };
};
const posts = (calls: Call[]) => calls.filter(call => call.route === FILE);

beforeEach(() => window.history.pushState({}, '', '/'));
afterEach(() => window.history.pushState({}, '', '/'));

describe('a login whose key the provider refused', () => {
  it('says Key refused, takes a new key in its place at once, and is ready after', async () => {
    const calls: Call[] = [];
    let list = loginList(answered(QUOTA_KEY_REFUSED_NOTE));
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: () => list,
        [FILE]: () => {
          list = loginList(answered('A local model has no quota and no bill.'));
          return {};
        },
        // A ferret that was running keeps the key it was started with: the daemon says so once the new one is stored.
        'GET /v1/restarts': () => ({
          outdated:
            posts(calls).length === 0
              ? []
              : [{ id: 'f1', name: 'lea', reasons: [{ kind: 'login', words: 'the key of glm-env changed' }] }],
          queued: [],
        }),
        'GET /v1/ferrets': [{ id: 'f1', name: 'lea', login: 'glm-env' }],
      },
      calls,
    );
    const status = () => c.querySelector('[data-login-status]')?.textContent ?? '';
    expect(c.querySelector('[data-login-old-key]')).toBeNull();
    expect(status()).toContain('Key refused');
    expect(status()).toContain('The provider refused this key when asked for its usage. Paste a new one.');
    expect(status()).toContain('New GLM / Z.ai key');
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    await until(() => c.querySelector('[data-login-missing-key]') === null, 'the box, gone');

    expect(posts(calls).map(call => call.body)).toEqual([{ name: 'GLM_WORK', value: KEY }]);
    expect(status()).toContain('Ready');
    expect(status()).not.toContain('Key refused');
    await until(() => c.querySelector('[data-login-old-key]') !== null, 'the ferret on the old key');
    expect(c.querySelector('[data-login-old-key]')?.textContent).toContain('still uses the old key: lea.');
    await view.unmount();
  });

  it('never replaces a key that was changed elsewhere since the page was read', async () => {
    const calls: Call[] = [];
    let list = loginList(answered(QUOTA_KEY_REFUSED_NOTE));
    const { view, c, paste, button, save } = await page({ [LIST]: () => list }, calls);
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    list = loginList(answered('A local model has no quota and no bill.'));
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    expect(c.querySelector('[data-login-key-saved]')?.textContent).toBe(
      'It is no longer sure that the provider refuses GLM_WORK, so the key you typed was not saved. Open this page again in a moment.',
    );
    expect(posts(calls)).toEqual([]);
    expect(c.innerHTML).not.toContain(KEY);
    await view.unmount();
  });

  it('offers no box when the login has two keys: nobody said which one was refused', async () => {
    const one = answered(QUOTA_KEY_REFUSED_NOTE);
    const second = { name: 'SECOND', kind: 'secret' as const, secrets: ['SECOND_KEY'], set: true };
    const { variables, ...rest } = environment([]);
    const { view, c } = await page({
      [LIST]: loginList({ ...one, environment: { ...rest, variables: [...variables, second] } }),
    });
    expect(c.querySelector('[data-login-missing-key]')).toBeNull();
    expect(c.querySelector('[data-login-status]')?.textContent).toContain(
      'Change the right one in Settings › Secrets.',
    );
    await view.unmount();
  });

  it('stands on the list with Change key, which opens the box', async () => {
    const view = await mount(
      <SignInsTab client={scripted({ [LIST]: loginList(answered(QUOTA_KEY_REFUSED_NOTE)) })} now={() => NOW} />,
    );
    const c = view.container;
    await until(() => c.querySelector('[data-login-row="glm-env"]') !== null, 'the row');
    expect(c.querySelector('[data-login-row="glm-env"]')?.textContent).toContain('Key refused');
    const change = must(c.querySelector<HTMLButtonElement>('[data-login-card-add-key="glm-env"]'), 'Change key');
    expect(change.textContent).toBe('Change key');
    await interact(() => change.click());
    expect(c.querySelector('[data-login-missing-key="GLM_WORK"]')).not.toBeNull();
    await view.unmount();
  });

  it('stays Ready when the provider only did not answer', async () => {
    const { view, c } = await page({
      [LIST]: loginList(answered('The provider’s quota endpoint did not answer, so its quota could not be read.')),
    });
    expect(c.querySelector('[data-login-status]')?.textContent).toContain('Ready');
    expect(c.querySelector('[data-login-missing-key]')).toBeNull();
    await view.unmount();
  });
});

describe('a login whose key is missing', () => {
  it('asks for the key by the name the login uses, files it in the Vault alone, and is ready after', async () => {
    const calls: Call[] = [];
    let stored = false;
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: () => loginList(glm(stored ? [] : ['GLM_WORK'])),
        [HELD]: held(),
        [FILE]: () => {
          stored = true;
          return { name: 'GLM_WORK' };
        },
      },
      calls,
    );
    const box = must(c.querySelector('[data-login-missing-key="GLM_WORK"]'), 'the box');
    expect(box.textContent).toContain('GLM / Z.ai key');
    expect(box.textContent).toContain('GLM_WORK');
    expect(c.querySelector('[data-login-status]')?.textContent).toContain('Its key is not on this machine yet.');
    expect(box.querySelector('input')?.type).toBe('password');
    expect(button().textContent).toBe('Save key');
    expect(button().disabled).toBe(true);

    await paste(` ${KEY} `);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');

    expect(posts(calls).map(call => call.body)).toEqual([{ name: 'GLM_WORK', value: KEY, onlyNew: true }]);
    expect(JSON.stringify(calls.filter(call => call.route !== FILE))).not.toContain(KEY);
    expect(c.innerHTML).not.toContain(KEY);
    await until(() => c.querySelector('[data-login-missing-key]') === null, 'the box, gone');
    expect(c.querySelector('[data-login-key-saved]')?.textContent).toBe(
      'Key saved. Press Test to check it with the provider.',
    );
    await view.unmount();
  });

  it('never replaces a key that is there by now, and says so', async () => {
    const calls: Call[] = [];
    const { view, c, paste, button, save } = await page(
      { [LIST]: loginList(glm(['GLM_WORK'])), [HELD]: held('GLM_WORK') },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    expect(c.querySelector('[data-login-key-saved]')?.textContent).toContain('was not saved');
    expect(posts(calls)).toEqual([]);
    await view.unmount();
  });

  it('saves a key whose name only one project holds: a login reads the machine’s own', async () => {
    const calls: Call[] = [];
    const [row] = held('GLM_WORK').secrets;
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: loginList(glm(['GLM_WORK'])),
        [HELD]: { ...held(), secrets: [{ ...row, scope: 'project', scopeId: 'prj-1' }] },
        [FILE]: { name: 'GLM_WORK' },
      },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    expect(posts(calls).map(call => call.body)).toEqual([{ name: 'GLM_WORK', value: KEY, onlyNew: true }]);
    await view.unmount();
  });

  it('says in plain words that the machine is older than the app, when it does not know the save', async () => {
    const { view, c, paste, button, save } = await page({
      [LIST]: loginList(glm(['GLM_WORK'])),
      [HELD]: held(),
      [FILE]: () => {
        const message = 'the request body is invalid — body: Unrecognized key: "onlyNew"';
        throw Object.assign(new Error('x'), { status: 400, code: 'invalid_request', message });
      },
    });
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');
    expect(c.querySelector('[data-change-refusal]')?.textContent).toBe(
      'Ferretry on this machine is older than this app, so the key was not saved. Update it there, or add the key as GLM_WORK in Settings › Secrets.',
    );
    await view.unmount();
  });

  it('asks again, and sends nothing, when the box was emptied while it looked', async () => {
    const calls: Call[] = [];
    let answer = (): void => undefined;
    const looking = new Promise<void>(resolve => (answer = resolve));
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: loginList(glm(['GLM_WORK'])),
        [HELD]: async () => {
          await looking;
          return held();
        },
      },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await paste('');
    answer();
    await until(() => c.querySelector('[data-login-missing-key] [data-change-refusal]') !== null, 'the sentence');
    expect(c.querySelector('[data-change-refusal]')?.textContent).toBe('The box was emptied. Paste the key again.');
    expect(posts(calls)).toEqual([]);
    await view.unmount();
  });

  it('never replaces a key saved from another device after it looked: the daemon says so', async () => {
    const calls: Call[] = [];
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: loginList(glm(['GLM_WORK'])),
        [HELD]: held(),
        [FILE]: Object.assign(new Error('x'), { status: 409, code: 'secret_exists', message: 'It is there.' }),
      },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    expect(posts(calls).map(call => call.body)).toEqual([{ name: 'GLM_WORK', value: KEY, onlyNew: true }]);
    expect(c.querySelector('[data-login-key-saved]')?.textContent).toContain('was not saved');
    await view.unmount();
  });

  it('sends nothing when the secret store cannot be read: an unreadable store lists no names', async () => {
    const calls: Call[] = [];
    const { view, c, paste, button, save } = await page(
      {
        [LIST]: loginList(glm(['GLM_WORK'])),
        [HELD]: { ...held(), health: 'damaged', diagnosis: 'Its file is not whole.' },
        [FILE]: { name: 'GLM_WORK' },
      },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    await save();
    await until(() => c.querySelector('[data-login-missing-key] [data-change-refusal]') !== null, 'the sentence');
    expect(c.querySelector('[data-change-refusal]')?.textContent).toBe(
      'The secret store on this machine cannot be read, so nothing was saved. Its file is not whole.',
    );
    expect(posts(calls)).toEqual([]);
    await view.unmount();
  });

  it('empties the box as the key is sent, says a refusal, and sends one key for two presses', async () => {
    const calls: Call[] = [];
    let release = (): void => undefined;
    const waiting = new Promise<void>(resolve => (release = resolve));
    const { view, c, paste, button } = await page(
      {
        [LIST]: loginList(glm(['GLM_WORK'])),
        [HELD]: held(),
        [FILE]: async () => {
          await waiting;
          throw Object.assign(new Error('x'), { status: 403, code: 'forbidden', message: 'This device may not.' });
        },
      },
      calls,
    );
    await paste(KEY);
    await until(() => !button().disabled, 'Save key, ready');
    const press = button();
    await interact(() => {
      press.click();
      press.click();
    });
    await until(() => posts(calls).length > 0, 'the request');
    const box = must(c.querySelector<HTMLInputElement>('[data-login-missing-key] input'), 'the box');
    expect(box.value).toBe('');
    release();
    await until(() => c.querySelector('[data-login-missing-key] [data-change-refusal]') !== null, 'the refusal');
    expect(c.querySelector('[data-change-refusal]')?.textContent).toBe(
      'This device may not. To try again, paste the key again.',
    );
    expect(posts(calls)).toHaveLength(1);
    expect(box.value).toBe('');
    expect(c.querySelector('[data-login-key-saved]')).toBeNull();
    expect(c.innerHTML).not.toContain(KEY);
    await view.unmount();
  });

  it('takes "Key saved." away as the next key is sent, so it never stands beside a refusal', async () => {
    const { view, c, paste } = await page({
      [LIST]: loginList(glm(['GLM_WORK', 'SECOND'], false)),
      [HELD]: held(),
      [FILE]: (call: Call) => {
        if ((call.body as { name: string }).name === 'GLM_WORK') return {};
        throw Object.assign(new Error('x'), {
          status: 400,
          code: 'invalid_request',
          message: 'The body is not understood',
        });
      },
    });
    const send = async (name: string) => {
      await paste(KEY, name);
      const press = () => c.querySelector<HTMLButtonElement>(`[data-login-missing-key="${name}"] [data-change-submit]`);
      await until(() => press()?.disabled === false, 'Save key, ready');
      await interact(() => press()?.click());
    };
    await send('GLM_WORK');
    await until(() => c.querySelector('[data-login-key-saved]') !== null, 'the answer');
    await send('SECOND');
    await until(() => c.querySelector('[data-change-refusal]') !== null, 'the refusal');

    expect(c.querySelector('[data-change-refusal]')?.textContent).toBe(
      'The body is not understood. To try again, paste the key again.',
    );
    expect(c.querySelector('[data-login-key-saved]')).toBeNull();
    await view.unmount();
  });

  it('asks for each missing key by name, and for none when all are there', async () => {
    const two = await page({ [LIST]: loginList(glm(['GLM_WORK', 'SECOND'], false)) });
    const boxes = Array.from(two.c.querySelectorAll('[data-login-missing-key]'));
    expect(boxes.map(box => box.querySelector('label > span')?.textContent)).toEqual(['Key: GLM_WORK', 'Key: SECOND']);
    await two.view.unmount();
    window.history.pushState({}, '', '/');
    const none = await page({ [LIST]: loginList(glm([])) });
    expect(none.c.querySelector('[data-login-missing-key]')).toBeNull();
    await none.view.unmount();
  });

  it('offers Add key on the login’s card, which opens the box', async () => {
    const view = await mount(
      <SignInsTab client={scripted({ [LIST]: loginList(glm(['GLM_WORK'])) })} now={() => NOW} />,
    );
    const c = view.container;
    await until(() => c.querySelector('[data-login-row="glm-env"]') !== null, 'the row');
    const add = must(c.querySelector<HTMLButtonElement>('[data-login-card-add-key="glm-env"]'), 'Add key');
    expect(add.textContent).toBe('Add key');
    await interact(() => add.click());
    expect(c.querySelector('[data-login-missing-key="GLM_WORK"]')).not.toBeNull();
    await view.unmount();
  });
});
