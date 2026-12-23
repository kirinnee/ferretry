import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { LoginEnvironment } from '../../../contract/index.ts';
import { MissingKeyForms } from '../../../app/features/missing-key-form.tsx';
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

  it('looks again after the passkey question, and leaves a key saved in the meantime alone', async () => {
    const run = async (answer: 'confirmed' | 'dismissed', savedMeanwhile: boolean) => {
      const calls: Call[] = [];
      const order: string[] = [];
      let there = false;
      const client = scripted(
        {
          [HELD]: () => {
            order.push('look');
            return there ? held('GLM_WORK') : held();
          },
          [FILE]: () => {
            order.push('write');
            return { name: 'GLM_WORK' };
          },
        },
        calls,
      );
      const view = await mount(
        <MissingKeyForms
          environment={environment(['GLM_WORK'])}
          client={client}
          machineName="studio"
          authority={{ kind: 'step-up' }}
          passkeyFirst={async () => {
            order.push('passkey');
            there = savedMeanwhile;
            return answer;
          }}
          reload={async () => undefined}
        />,
      );
      const c = view.container;
      await typeInto(must(c.querySelector<HTMLInputElement>('[data-login-missing-key] input'), 'the box'), KEY);
      await interact(() => must(c.querySelector<HTMLButtonElement>('[data-change-submit]'), 'Save key').click());
      const said = () => c.querySelector('[data-login-key-saved], [data-change-refusal]')?.textContent;
      await until(() => said() !== undefined, 'the answer');
      const result = { order, said: said(), posts: posts(calls).length };
      await view.unmount();
      return result;
    };

    expect(await run('confirmed', false)).toEqual({
      order: ['look', 'passkey', 'look', 'write'],
      said: 'Key saved. Press Test to check it with the provider.',
      posts: 1,
    });
    expect(await run('confirmed', true)).toEqual({
      order: ['look', 'passkey', 'look'],
      said: 'GLM_WORK was already in the secret store, so the key you typed was not saved.',
      posts: 0,
    });
    expect(await run('dismissed', false)).toEqual({
      order: ['look', 'passkey'],
      said: 'Not saved: it was not confirmed with your passkey.',
      posts: 0,
    });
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
