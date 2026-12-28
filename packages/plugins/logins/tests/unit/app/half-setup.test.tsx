import { afterEach, describe, expect, it } from 'bun:test';
import { type LoginEnvironment, LoginEnvironmentSchema, type RestingHalf } from '../../../contract/index.ts';
import { HalfSetups } from '../../../app/features/half-setup.tsx';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { typeInto } from './support/typing.ts';

// The press that sets up a tool that gets no key: nothing chosen before, the whole sentence beside Save, one write, and no key left behind.

const KEY = 'SENTINEL-made-up-words';
const STAGE = 'POST /v1/logins/changes';
const APPLY = 'POST /v1/logins/changes/:changeId/apply';
const HELD = 'GET /v1/secrets';
const TEST = 'POST /v1/logins/:loginId/test';
const AT = '2026-12-28T08:00:00.000Z';
const CODEX: RestingHalf = {
  half: 'codex',
  tool: 'Codex',
  maker: 'DeepSeek',
  sentence: 'Codex gets no key.',
  keys: ['DEEPSEEK_API_KEY'] as never,
  place: 'api.deepseek.com',
};
const COPILOT: RestingHalf = {
  ...CODEX,
  half: 'copilot',
  tool: 'GitHub Copilot',
  sentence: 'GitHub Copilot gets no key.',
};
const environment = (...resting: RestingHalf[]): LoginEnvironment => ({
  preset: { id: 'deepseek', label: 'DeepSeek', docs: 'https://docs.example.test' },
  variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['DEEPSEEK_API_KEY'], set: true }],
  quotaSource: 'deepseek-balance',
  ...(resting.length === 0 ? {} : { resting: resting.map(part => part.sentence), restingParts: resting }),
  missingSecrets: [],
  test: { available: true, spends: 'nothing', note: 'Reads your balance.' },
});
const held = (...names: string[]) => ({
  v: 1,
  health: 'ready',
  secrets: names.map(name => ({ name, createdAt: AT, updatedAt: AT })),
  references: [],
});
const staged = (call: Call) => ({
  id: 'c1',
  change: call.body,
  summary: 'Set up Codex on login ds',
  consequences: [],
  saves: ['logins/ds.yaml'],
  expiresAt: AT,
  state: 'pending',
});
const answered = (code: string, message = 'The provider accepted this login.') => ({
  loginId: 'ds',
  ok: code === 'ok',
  code,
  message,
  spent: 'nothing',
  at: AT,
});

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

const page = async (routes: Record<string, unknown> = {}, parts: RestingHalf[] = [CODEX]) => {
  const calls: Call[] = [];
  let reloads = 0;
  const client = scripted(
    {
      [HELD]: held('DEEPSEEK_API_KEY', 'DEEPSEEK_SECOND', 'GITHUB_TOKEN'),
      [STAGE]: staged,
      [APPLY]: { outcome: 'applied' },
      [TEST]: answered('ok'),
      ...routes,
    },
    calls,
  );
  const view = await mount(
    <HalfSetups
      loginId="ds"
      environment={environment(...parts)}
      client={client}
      online
      machineName="box"
      reload={async () => {
        reloads += 1;
      }}
    />,
  );
  unmount = view.unmount;
  const c = view.container;
  const at = <T extends HTMLElement = HTMLButtonElement>(selector: string): T =>
    must(c.querySelector<T>(selector), selector);
  const press = (selector: string) => interact(() => at(selector).click());
  const words = (selector: string) => c.querySelector(selector)?.textContent ?? null;
  const choose = async (title: string) => {
    const card = must(
      [...c.querySelectorAll('label')].find(label => label.textContent?.includes(title)),
      title,
    );
    await interact(() => must(card.querySelector('input'), 'the radio').click());
  };
  const pick = async (label: string, box = '[role="combobox"]') => {
    await until(() => !at(box).hasAttribute('disabled'), 'the keys, read');
    await press(box);
    const row = must(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(each => each.textContent === label),
      label,
    );
    await interact(() => row.click());
  };
  const save = () => at('[data-change-submit]');
  const sent = (route: string) => calls.filter(call => call.route === route).map(call => call.body);
  return { c, at, press, words, choose, pick, save, sent, calls, reloads: () => reloads };
};

describe('a computer of the version before', () => {
  it('says the sentence of each tool that gets no key, and offers no button it could not follow', async () => {
    const { restingParts: _parts, ...before } = environment(CODEX, COPILOT);
    const read = LoginEnvironmentSchema.parse(before);
    expect(read.resting).toEqual(['Codex gets no key.', 'GitHub Copilot gets no key.']);
    const view = await mount(
      <HalfSetups
        loginId="ds"
        environment={read}
        client={scripted({})}
        online
        machineName="box"
        reload={async () => {}}
      />,
    );
    unmount = view.unmount;
    expect([...view.container.querySelectorAll('[data-login-resting]')].map(line => line.textContent)).toEqual([
      'Codex gets no key.',
      'GitHub Copilot gets no key.',
    ]);
    expect(view.container.querySelector('button')).toBeNull();
  });
});

describe('a tool that gets no key', () => {
  it('has one button each; nothing is chosen before, and Cancel leaves everything as it was', async () => {
    const p = await page({}, [CODEX, COPILOT]);
    expect([...p.c.querySelectorAll('button')].map(button => button.textContent)).toEqual([
      'Set up Codex',
      'Set up GitHub Copilot',
    ]);
    await p.press('[data-half-setup="codex"] [data-half-setup-open]');
    expect(p.c.querySelectorAll('input:checked')).toHaveLength(0);
    expect(p.c.querySelector('[data-half-setup-address], [data-half-setup-key], [data-half-setup-sends]')).toBeNull();
    expect(p.save().disabled).toBe(true);
    await p.press('[data-half-setup-cancel]');
    expect(p.c.querySelector('[data-half-setup-form]')).toBeNull();
    expect(p.calls.every(call => call.route.startsWith('GET '))).toBe(true);
  });

  it('the same key at another address: an empty field, the sentence, one write, then the Test of this tool alone', async () => {
    const p = await page({ [TEST]: answered('not_testable', 'Ferretry does not Test it there.') });
    await p.press('[data-half-setup-open]');
    await p.choose('Same key, at another address');
    expect(p.at<HTMLInputElement>('[data-half-setup-address]').value).toBe('');
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-address]'), 'gateway.example.com');
    expect(p.save().disabled).toBe(true);
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-address]'), ' https://gateway.example.com/v1');
    // The maker's own address: no "will send", what to do instead, and no Save.
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-address]'), 'https://me:word@gateway.example.com/v1');
    expect(p.words('[data-half-setup-named]')).toBe(
      'A name and a password in an address are not kept. Write the address without them.',
    );
    expect(p.save().disabled).toBe(true);
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-address]'), 'https://api.deepseek.com/v1');
    expect(p.words('[data-half-setup-sends]')).toBeNull();
    expect(p.words('[data-half-setup-refused]')).toBe(
      'That is DeepSeek\'s own address, and this key belongs to another one. Choose "At DeepSeek, with a key of its own".',
    );
    expect(p.save().disabled).toBe(true);
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-address]'), 'https://gateway.example.com/v1');
    expect(p.words('[data-half-setup-refused]')).toBeNull();
    expect(p.words('[data-half-setup-sends]')).toBe(
      'Codex will send DEEPSEEK_API_KEY to gateway.example.com. The rest of this login stays as it is.',
    );
    await until(() => !p.save().disabled, 'Save, ready');
    await p.press('[data-change-submit]');
    await until(() => p.words('[data-login-test-result]') !== null, 'the answer of the Test');
    expect(p.sent(STAGE)).toEqual([
      {
        kind: 'login.half',
        id: 'ds',
        half: 'codex',
        choice: { address: 'https://gateway.example.com/v1', keys: ['DEEPSEEK_API_KEY'] },
      },
    ]);
    expect(p.sent(TEST)).toEqual([{ half: 'codex' }]);
    expect(p.words('[data-login-test-result="not_testable"]')).toBe('Ferretry does not Test it there.');
    expect(p.words('[data-half-setup-done="codex"] [role="status"]')).toBe('Codex is set up.');
    expect(p.reloads()).toBe(1);
  });

  it('a key of its own: a key the login uses already is not offered, a saved one goes in by its name', async () => {
    const p = await page();
    await p.press('[data-half-setup-open]');
    await p.choose('At DeepSeek, with a key of its own');
    expect(p.words('[data-half-setup-sends]')).toBeNull();
    await p.pick('DEEPSEEK_SECOND');
    expect(p.words('[data-half-setup-sends]')).toContain('Codex will send DEEPSEEK_SECOND to api.deepseek.com.');
    expect(p.words('[data-half-setup-strange]')).toBeNull();
    expect(p.save().disabled).toBe(false);
    await p.press('[role="combobox"]');
    expect([...document.querySelectorAll('[role="option"]')].map(row => row.textContent)).toEqual([
      'Paste a new key',
      'DEEPSEEK_SECOND',
      'Other saved keys',
    ]);
    await p.press('[role="combobox"]');
    await p.press('[data-change-submit]');
    await until(() => p.words('[data-login-test-result="ok"]') !== null, 'the Test');
    expect((p.sent(STAGE)[0] as { choice: unknown }).choice).toEqual({ secret: 'DEEPSEEK_SECOND' });
  });

  it('a key named after nobody of them stands behind one line, and the page says once more where it would go', async () => {
    const p = await page();
    await p.press('[data-half-setup-open]');
    await p.choose('At DeepSeek, with a key of its own');
    await p.pick('Other saved keys');
    expect(p.save().disabled).toBe(true);
    expect(p.words('[data-half-setup-sends]')).toBeNull();
    await p.pick('GITHUB_TOKEN', '[data-half-setup-other] [role="combobox"]');
    expect(p.words('[data-half-setup-sends]')).toContain('Codex will send GITHUB_TOKEN to api.deepseek.com.');
    expect(p.words('[data-half-setup-strange]')).toBe(
      'GITHUB_TOKEN is not named after DeepSeek. Save only when it is a key of DeepSeek: api.deepseek.com will get it.',
    );
    await p.press('[data-change-submit]');
    await until(() => p.sent(STAGE).length > 0, 'the change');
    expect((p.sent(STAGE)[0] as { choice: unknown }).choice).toEqual({ secret: 'GITHUB_TOKEN' });
    await unmount?.();
    // None of that kind saved: no such line.
    const few = await page({ [HELD]: held('DEEPSEEK_API_KEY') });
    await few.press('[data-half-setup-open]');
    await few.choose('At DeepSeek, with a key of its own');
    await until(() => !few.at('[role="combobox"]').hasAttribute('disabled'), 'the keys, read');
    await few.press('[role="combobox"]');
    expect([...document.querySelectorAll('[role="option"]')].map(line => line.textContent)).toEqual([
      'Paste a new key',
    ]);
  });

  const pasting = async (routes: Record<string, unknown> = {}, key = KEY) => {
    const p = await page(routes);
    await p.press('[data-half-setup-open]');
    await p.choose('At DeepSeek, with a key of its own');
    await p.pick('Paste a new key');
    expect(p.save().disabled).toBe(true);
    await typeInto(p.at<HTMLInputElement>('[data-half-setup-key]'), key);
    await until(() => !p.save().disabled, 'Save, ready');
    expect(p.words('[data-half-setup-sends]')).toBe(
      'Codex will send the key you paste (saved as DEEPSEEK_API_KEY_2) to api.deepseek.com. The rest of this login stays as it is.',
    );
    await p.press('[data-change-submit]');
    return p;
  };

  it('a pasted key goes once, with the apply alone, and stands nowhere on the page', async () => {
    const p = await pasting();
    await until(() => p.words('[data-login-test-result="ok"]') !== null, 'the Test');
    expect(p.sent(STAGE)).toMatchObject([{ choice: { secret: 'DEEPSEEK_API_KEY_2', fresh: true } }]);
    expect(p.sent(APPLY)).toEqual([{ key: KEY }]);
    expect(p.calls.map(call => call.route).filter(route => route.startsWith('POST'))).toEqual([STAGE, APPLY, TEST]);
    expect(p.c.innerHTML).not.toContain(KEY);
    expect(JSON.stringify(p.calls.filter(call => call.route !== APPLY))).not.toContain(KEY);
  });

  it('a refused save says why beside Save, shows the next free name, and can be pressed again; a held one waits', async () => {
    let reads = 0;
    const p = await pasting({
      [HELD]: () => {
        reads += 1;
        return reads === 1 ? held('DEEPSEEK_API_KEY') : held('DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY_2');
      },
      [APPLY]: Object.assign(new Error('That name is taken.'), { status: 409, code: 'login_change_refused' }),
    });
    await until(() => p.words('[data-half-setup-sends]')?.includes('_3') === true, 'the next name');
    expect(p.words('[data-change-refusal]')).toBe('That name is taken.');
    expect(p.save().disabled).toBe(false);
    expect(p.sent(TEST)).toEqual([]);
    expect(p.reloads()).toBe(0);
    await unmount?.();
    const waiting = await pasting({ [APPLY]: { outcome: 'held', sentences: ['a new address'] } });
    await until(() => waiting.words('[data-change-refusal]') !== null, 'what waits');
    expect(waiting.words('[data-change-refusal]')).toContain('Waiting for your confirmation');
    expect(waiting.sent(TEST)).toEqual([]);
  });

  it('what is no key is refused before anything is sent', async () => {
    for (const [text, why] of [
      ['abc', 'too short'],
      ['made-up-words for-a-key', 'There is a space or a line break in it.'],
    ] as const) {
      const p = await pasting({}, text);
      await until(() => p.words('[data-change-refusal]') !== null, 'the refusal');
      expect(p.words('[data-change-refusal]')).toContain(why);
      expect(p.sent(STAGE)).toEqual([]);
      await unmount?.();
    }
  });

  it('a space a key was copied with is taken away, and nothing is said', async () => {
    const p = await pasting({}, `  ${KEY} `);
    await until(() => p.sent(APPLY).length > 0, 'the apply');
    expect(p.sent(APPLY)).toEqual([{ key: KEY }]);
  });

  it('a Test that costs a token is asked about first', async () => {
    let asked = 0;
    const p = await page({
      [TEST]: () => {
        asked += 1;
        return asked === 1 ? answered('consent_required') : { ...answered('ok'), spent: 'one-token' };
      },
    });
    await p.press('[data-half-setup-open]');
    await p.choose('At DeepSeek, with a key of its own');
    await p.pick('DEEPSEEK_SECOND');
    await p.press('[data-change-submit]');
    await until(() => p.words('[data-login-test-consent]') !== null, 'the question');
    expect(p.sent(TEST)).toEqual([{ half: 'codex' }]);
    await p.press('[data-login-test-send]');
    await until(() => p.words('[data-login-test-result="ok"]') !== null, 'the answer');
    expect(p.sent(TEST)).toEqual([{ half: 'codex' }, { allowInference: true, half: 'codex' }]);
  });

  it('says it when the saved keys cannot be read', async () => {
    const p = await page({ [HELD]: new Error('gone') });
    await p.press('[data-half-setup-open]');
    await until(() => p.words('[data-change-refusal]') !== null, 'the refusal');
    expect(p.words('[data-change-refusal]')).toContain('didn’t answer');
  });
});
