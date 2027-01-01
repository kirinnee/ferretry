import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type LoginEnvironment, QUOTA_KEY_REFUSED_NOTE } from '../../../contract/index.ts';
import { SignInsTab } from '../../../app/features/sign-ins-tab.tsx';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './support/client.ts';
import { localModelsFixture as n } from './support/local-models.ts';
import { typeInto } from './support/typing.ts';

// The read-only cases of the Sign-ins tab: what the list and a login's page SHOW.

// Opening a login writes its address, so the window's hash is reset around every test here: the
// tab must never start on a page a previous test happened to leave behind, nor leave one behind.
beforeEach(() => {
  window.history.pushState({}, '', '/');
});
afterEach(() => {
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const LIST = 'GET /v1/logins';
const REFRESH = 'POST /v1/models/local/refresh';
const NOW = Date.parse('2026-10-13T08:00:00.000Z');

const until = async (shown: () => boolean, what: string): Promise<void> => {
  for (let elapsed = 0; elapsed < 2_000 && !shown(); elapsed += 10)
    await interact(() => new Promise(resolve => setTimeout(resolve, 10)));
  if (!shown()) throw new Error(`never shown: ${what}`);
};

const text = (container: HTMLElement, selector: string): string | undefined =>
  container.querySelector(selector)?.textContent ?? undefined;

const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
};

const status = (word: string, label: string, explanation: string) => ({
  word,
  label,
  reason: 'access_current',
  explanation,
  lastCheckInconclusive: false,
});

const open = async (logins: ReturnType<typeof login>[], calls: Call[] = [], extra: Record<string, unknown> = {}) => {
  const view = await mount(
    <SignInsTab client={scripted({ [LIST]: loginList(...logins), ...extra }, calls)} now={() => NOW} />,
  );
  await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
  return view;
};

const personal = login({
  id: 'claude-personal',
  label: 'personal',
  sharedWithTerminal: true,
  usedBy: ['claude-default', 'claude-agent', 'claude-review'],
  usage: {
    fiveHour: { usedPercent: 38, resetsAt: '2026-10-13T10:00:00.000Z' },
    weekly: { usedPercent: 83, resetsAt: '2026-10-16T08:00:00.000Z' },
    at: '2026-10-13T07:30:00.000Z',
  },
});
const work = login({
  id: 'claude-work',
  label: 'work',
  email: 'work@example.com',
  needsLabel: true,
  status: status('refresh_due', 'Refresh due', 'Refresh soon.'),
  usage: { fiveHour: {}, weekly: {} },
});
const codex = login({
  id: 'codex',
  harness: 'codex',
  harnesses: ['codex'],
  email: 'c@example.com',
  sharedWithTerminal: true,
  usage: { fiveHour: {}, weekly: {} },
});

describe('what is left on a login', () => {
  const read = (at: string | undefined, store = 'ferretry') =>
    login({
      store,
      usage: {
        fiveHour: { usedPercent: 12, resetsAt: '2026-10-13T10:00:00.000Z' },
        weekly: {},
        ...(at === undefined ? {} : { at }),
      },
    });
  const bar = (container: HTMLElement) =>
    container.querySelector('[data-login-usage] [role="img"]')?.getAttribute('aria-label');

  it('always says how old a number is, and never claims a number with no time is fresh', async () => {
    expect(bar((await open([read('2026-10-10T07:00:00.000Z')])).container)).toBe(
      '5h: 12% used, read 3 days ago · resets in 2h',
    );
    expect(bar((await open([read('2026-10-13T06:30:00.000Z')])).container)).toBe(
      '5h: 12% used, read 1 h ago · resets in 2h',
    );
    expect(bar((await open([read('2026-10-13T07:30:00.000Z')])).container)).toBe(
      '5h: 12% used, read 30 min ago · resets in 2h',
    );
    expect(bar((await open([read(undefined)])).container)).toBe('5h: 12% used, read time not known · resets in 2h');
  });

  /** The page over a list whose every read is answered by hand, in any order, and the way to say `logins.changed`. */
  const byHand = async () => {
    const answers: ((list: unknown) => void)[] = [];
    const listeners: (() => void)[] = [];
    // Only the reads of the list are answered by hand; what a card asks for itself once it is drawn fails.
    const list = scripted({ [LIST]: () => new Promise(resolve => answers.push(resolve)) });
    const client = {
      ...list,
      subscribe: ((_event: unknown, listener: () => void) => {
        listeners.push(listener);
        return () => undefined;
      }) as never,
    };
    const view = await mount(<SignInsTab client={client} now={() => NOW} />);
    const changed = () =>
      interact(() => {
        for (const listener of listeners) listener();
      });
    const answer = (read: number, ...rows: Parameters<typeof loginList>) =>
      interact(() => must(answers[read], `read ${read}`)(loginList(...rows)));
    return { view, answers, changed, answer, shows: () => view.container.textContent ?? '' };
  };
  const used = (percent: number, more: Parameters<typeof login>[0] = {}) =>
    login({ usage: { fiveHour: { usedPercent: percent }, weekly: {} }, ...more });

  it('never lets an older answer that arrives late replace a newer one', async () => {
    const page = await byHand();
    await page.answer(0, used(10));
    await until(() => page.shows().includes('10% used'), 'the first numbers');
    await page.changed();
    await page.changed();
    await page.answer(2, used(30));
    await until(() => page.shows().includes('30% used'), 'the newer numbers');
    await page.answer(1, used(20));
    expect(page.shows()).toContain('30% used');
    expect(page.shows()).not.toContain('20% used');
  });

  it('keeps newer numbers that came while the whole list was being read, without a third read', async () => {
    const page = await byHand();
    await page.changed();
    await page.answer(1, used(30));
    await page.answer(0, used(10));
    await until(() => page.shows().includes('30% used'), 'the newer numbers');
    expect(page.answers).toHaveLength(2);
  });

  const asked = (note: string) => ({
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
  });
  const refusedNow = asked(QUOTA_KEY_REFUSED_NOTE);
  const goodNow = asked('A local model has no quota and no bill.');
  const key = (id: string, usage: ReturnType<typeof asked>) =>
    login({
      id,
      store: 'environment',
      email: undefined,
      usage,
      environment: {
        variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true }],
        quotaSource: 'zai-coding-plan',
        missingSecrets: [],
        test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
      },
    });
  const groupOf = (container: HTMLElement, id: string) =>
    container
      .querySelector(`[data-login-row="${id}"]`)
      ?.closest('[data-logins-group]')
      ?.getAttribute('data-logins-group');

  it('holds back a key that turns out refused, or good again, until the person moves on', async () => {
    const page = await byHand();
    const c = page.view.container;
    await page.answer(0, key('one', goodNow), key('two', refusedNow));
    await until(() => groupOf(c, 'two') === 'needs-key', 'the two cards');
    expect(groupOf(c, 'one')).toBe('claude-code');
    await page.changed();
    await page.answer(1, key('one', refusedNow), key('two', goodNow));
    expect([groupOf(c, 'one'), groupOf(c, 'two')]).toEqual(['claude-code', 'needs-key']);

    // Opening a page is the person's own act: now it says what is true.
    await click(c.querySelector('[data-login-row="one"]'), 'the row');
    await until(() => c.querySelector('[data-login-missing-key="ZAI_API_KEY"]') !== null, 'the box for a new key');
  });

  it('never closes the box for a new key while somebody types in it', async () => {
    const page = await byHand();
    const c = page.view.container;
    await page.answer(0, key('two', refusedNow));
    await until(() => c.querySelector('[data-login-row="two"]') !== null, 'the card');
    await click(c.querySelector('[data-login-row="two"]'), 'the row');
    const box = must(c.querySelector<HTMLInputElement>('[data-login-missing-key-input]'), 'the box');
    await typeInto(box, 'made-up-words');
    await page.changed();
    await page.answer(1, key('two', goodNow));
    expect(c.querySelector('[data-login-missing-key-input]')).toBe(box);
    expect(box.value).toBe('made-up-words');
    await click(c.querySelector('[data-page-back]'), 'Logins');
    await until(() => groupOf(c, 'two') === 'claude-code', 'the card among the good ones');
  });

  it('takes only the numbers of the cards shown in the background: none moves or changes under a person, and a new login is added', async () => {
    const page = await byHand();
    await page.answer(0, used(10));
    await until(() => page.shows().includes('10% used'), 'the card');
    const cards = () =>
      Array.from(page.view.container.querySelectorAll('[data-logins-group]')).map(
        group => `${group.getAttribute('data-logins-group')}:${group.querySelectorAll('[data-login-row]').length}`,
      );
    const before = cards();
    const card = page.view.container.querySelector('[data-login-row]');
    await page.changed();
    await page.answer(
      1,
      used(44, { status: status('needs_sign_in', 'Needs sign-in', 'Sign in.') }),
      used(1, { id: 'another', harness: 'codex', harnesses: ['codex'] }),
    );
    await until(() => page.shows().includes('44% used'), 'the numbers');
    // The login the page did not hold is added after the others (nobody was in the middle of it); the shown card stays where it was.
    expect(cards()).toEqual([...before, 'codex:1']);
    expect(page.view.container.querySelector('[data-login-row]')).toBe(card);
    expect(page.shows()).not.toContain('Needs sign-in');
  });

  it('shows the numbers of a new sign-in when they arrive, without another visit', async () => {
    const listeners: (() => void)[] = [];
    let used: number | undefined;
    const client = {
      ...scripted({
        [LIST]: () =>
          loginList(login({ usage: { fiveHour: used === undefined ? {} : { usedPercent: used }, weekly: {} } })),
      }),
      subscribe: ((_event: unknown, listener: () => void) => {
        listeners.push(listener);
        return () => undefined;
      }) as never,
    };
    const view = await mount(<SignInsTab client={client} now={() => NOW} />);
    await until(() => view.container.querySelector('[data-login-usage="unknown"]') !== null, 'no numbers yet');

    used = 42;
    await interact(() => {
      for (const listener of listeners) listener();
    });

    await until(() => (view.container.textContent ?? '').includes('42% used'), 'the numbers');
  });

  it('says how a sign-in shared with the terminal gets its number, and why there may be none', async () => {
    const view = await open([login({ store: 'host', usage: { fiveHour: {}, weekly: {} } })]);
    expect(text(view.container, '[data-login-usage="unknown"]')).toBe(
      'No number yet. Check now reads it with your terminal’s sign-in. If none comes, there is no sign-in file in its usual place (a Mac keeps it in the keychain), the sign-in ran out, or the company did not answer.',
    );
  });
});

describe('the Sign-ins list', () => {
  it('groups logins by tool, with status, use, badges and the usage bars', async () => {
    const view = await open([personal, work, codex]);
    const c = view.container;
    expect(text(c, '[data-logins-heading] > div:last-child > p')).toBe('3 logins on box');
    const claude = must(c.querySelector('[data-logins-group="claude-code"]'), 'the Claude group');
    expect(claude.querySelector('h4')?.textContent).toBe('Claude Code');
    expect(
      must(c.querySelector('[data-logins-group="codex"]'), 'the Codex group').querySelector('h4')?.textContent,
    ).toBe('Codex');
    expect(
      Array.from(claude.querySelectorAll('[data-login-row]')).map(row => row.getAttribute('data-login-row')),
    ).toEqual(['claude-personal', 'claude-work']);

    const row = must(c.querySelector('[data-login-row="claude-personal"]'), 'personal row');
    // Named by its email, with the word the person gave it beside it, then the file name `fy` uses.
    expect(row.querySelector('[data-login-name]')?.textContent).toBe('you@example.com · personal');
    expect(row.querySelector('[data-login-email]')).toBeNull();
    expect(row.querySelector('[data-login-file]')?.textContent).toBe('claude-personal');
    // A card sits under its tool's heading, so it carries no "Claude only" chip.
    // And nothing says that the terminal uses the same login: the owner had that line taken out.
    expect(row.querySelector('[data-login-badges]')?.textContent).toBe('');
    expect(row.textContent).toContain('Ready · Used by 3 runtimes');
    const bars = Array.from(row.querySelectorAll('[role="img"]'));
    expect(bars.map(bar => bar.getAttribute('aria-label'))).toEqual([
      '5h: 38% used, read 30 min ago · resets in 2h',
      'Week: 83% used, read 30 min ago · resets in 3d',
    ]);
    expect(bars[0]?.querySelector('span')?.className).toContain('bg-accent');
    expect(bars[1]?.querySelector('span')?.className).toContain('bg-warn');
    expect(bars[1]?.querySelector('span')?.getAttribute('style')).toContain('83%');

    const refresh = must(c.querySelector('[data-login-row="claude-work"]'), 'work row');
    expect(refresh.textContent).toContain('Refresh due · Used by 1 runtime');
    expect(refresh.querySelector('[data-login-usage]')).toBeNull();
    expect(refresh.querySelector('[data-login-badges]')?.textContent).toBe('');

    const codexRow = must(c.querySelector('[data-login-row="codex"]'), 'codex row');
    expect(codexRow.textContent).not.toContain('Shared with');
    expect(codexRow.querySelector('[data-login-usage="unknown"]')?.textContent).toBe('Usage not measured yet');
    expect(c.querySelector('[data-logins-labels-hint]')?.textContent).toContain('Two logins share an email');
    await view.unmount();
  });

  it('says what it cannot measure, copied slots, and a login whose email nobody told us', async () => {
    const slot = login({
      id: 'claude-slot',
      email: undefined,
      clonedFrom: 'laptop',
      usedBy: [],
      status: status('needs_sign_in', 'Needs sign-in', 'Sign in.'),
    });
    const half = login({
      id: 'claude-half',
      email: 'half@example.com',
      usedBy: [],
      usage: { fiveHour: { usedPercent: 12.4, resetsAt: '2026-10-13T07:00:00.000Z' }, weekly: {} },
    });
    const view = await open([slot, half]);
    const c = view.container;
    const slotRow = must(c.querySelector('[data-login-row="claude-slot"]'), 'slot row');
    expect(slotRow.querySelector('[data-login-name]')?.textContent).toBe('Claude');
    expect(slotRow.querySelector('[data-login-email]')).toBeNull();
    expect(slotRow.querySelector('[data-login-file]')?.textContent).toBe('claude-slot');
    expect(slotRow.querySelector('[data-login-badges]')?.textContent).toBe('Copied slot from laptop');
    expect(slotRow.textContent).toContain('Needs sign-in · Not used yet');
    const halfRow = must(c.querySelector('[data-login-row="claude-half"]'), 'half row');
    const words = Array.from(halfRow.querySelectorAll('[role="img"]')).map(each => each.getAttribute('aria-label'));
    expect(words[0]).toMatch(/^5h: refilled at .+, not read since$/u);
    expect(words[1]).toBe('Week: never read');
    expect(halfRow.textContent).toContain('never read');
    expect(halfRow.querySelector('[data-login-badges]')?.textContent).toBe('');
    expect(c.querySelector('[data-logins-labels-hint]')).toBeNull();
    expect(c.querySelector('[data-logins-group="codex"]')).toBeNull();
    await view.unmount();
  });

  it('lists a login that drives both CLIs once, in its own group', async () => {
    const dual = login({ id: 'deepseek', store: 'environment', email: undefined, harnesses: ['claude-code', 'codex'] });
    const view = await open([login({ id: 'claude' }), dual]);
    const c = view.container;
    expect(
      Array.from(c.querySelectorAll('[data-logins-group]')).map(group => group.getAttribute('data-logins-group')),
    ).toEqual(['claude-code', 'both']);
    const both = must(c.querySelector('[data-logins-group="both"]'), 'the both group');
    expect(both.querySelector('h4')?.textContent).toBe('Works with both');
    expect(c.querySelectorAll('[data-login-row="deepseek"]')).toHaveLength(1);
    await click(c.querySelector('[data-login-row="deepseek"]'), 'the row');
    expect(text(c, 'h3')).toBe('API key');
    await view.unmount();
  });

  it('explains the labels when a login says it needs one, even before two share an email', async () => {
    const view = await open([login({ id: 'claude-a', email: 'a@example.com', needsLabel: true })]);
    expect(view.container.querySelector('[data-logins-labels-hint]')).not.toBeNull();
    expect(text(view.container, '[data-logins-heading] > div:last-child > p')).toBe('1 login on box');
    await view.unmount();
  });

  it('reads first, then lists', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const inner = scripted({ [LIST]: loginList(login()) });
    const view = await mount(<SignInsTab client={{ call: async (...args) => (await gate, inner.call(...args)) }} />);
    expect(text(view.container, '[data-loading="page"]')).toBe('Reading the logins on this machine…');
    release();
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
    expect(view.container.querySelector('[data-loading="page"]')).toBeNull();
    await view.unmount();
  });

  it('with no logins it says so and offers Add a login; backing out returns to the list', async () => {
    const view = await mount(<SignInsTab client={scripted({ [LIST]: loginList() })} />);
    await until(() => view.container.querySelector('[data-logins-empty]') !== null, 'the empty state');
    expect(text(view.container, '[data-logins-empty] h3')).toBe('No logins on box');
    expect(text(view.container, '[data-logins-empty] p')).toBe(
      'A login is one sign-in or key to Claude Code or Codex. It belongs to this machine.',
    );
    await click(view.container.querySelector('[data-logins-empty] [data-add-login]'), 'Add a login');
    expect(view.container.querySelector('[data-logins-adding]')).not.toBeNull();
    await click(view.container.querySelector('[data-logins-adding] button'), 'Logins');
    expect(view.container.querySelector('[data-logins-empty]')).not.toBeNull();
    await view.unmount();
  });
});

describe('a login’s page', () => {
  it('shows the status and its words, the usage, who uses it, and goes back to the list', async () => {
    const view = await open([personal, work, codex]);
    const c = view.container;
    await click(c.querySelector('[data-login-row="claude-personal"]'), 'the row');
    expect(c.querySelector('[data-login-page]')?.getAttribute('data-login-page')).toBe('claude-personal');
    // The page's title is the login's own name, the same words its card uses.
    expect(text(c, 'h3')).toBe('you@example.com · personal');
    // The file name has its own small line under it.
    expect(text(c, '[data-login-file]')).toBe('claude-personal');
    expect(text(c, '[data-login-page] [data-login-badges]')).toBe('');
    expect(c.querySelector('[data-login-status]')?.getAttribute('data-login-status')).toBe('ready');
    expect(c.querySelectorAll('[data-login-status] [role="img"]')).toHaveLength(2);
    // A count a person reads; the runtimes' stored names are one hover away.
    expect(text(c, '[data-login-used-by]')).toBe('Used by 3 runtimes');
    expect(c.querySelector('[data-login-used-by]')?.getAttribute('title')).toBe(
      'claude-default, claude-agent, claude-review',
    );
    await click(c.querySelector('[data-page-back]'), 'Logins');
    expect(c.querySelector('[data-login-page]')).toBeNull();
    expect(c.querySelectorAll('[data-login-row]')).toHaveLength(3);
    await view.unmount();
  });

  it('a login with a runtime made automatically says so, and still counts it', async () => {
    const auto = login({ id: 'claude-glm', email: undefined, usedBy: ['claude-glm'], usedByDerived: ['claude-glm'] });
    const view = await open([auto]);
    await click(view.container.querySelector('[data-login-row="claude-glm"]'), 'the row');
    // It is called what the login is called; the stored name stays one hover away.
    expect(text(view.container, '[data-login-used-by]')).toBe(
      `Used by 1 runtime (made automatically): ${text(view.container, 'h3')}`,
    );
    expect(view.container.querySelector('[data-login-used-by]')?.getAttribute('title')).toBe('claude-glm');
    await view.unmount();
  });

  it('a login nothing uses says so, and a copied empty slot says it needs a sign-in rather than offering a check', async () => {
    const slot = login({
      id: 'claude-slot',
      email: undefined,
      clonedFrom: 'laptop',
      usedBy: [],
      status: status('needs_sign_in', 'Needs sign-in', 'Sign in once and every runtime that uses it can launch.'),
    });
    const view = await open([slot]);
    await click(view.container.querySelector('[data-login-row="claude-slot"]'), 'the row');
    expect(text(view.container, '[data-login-status]')).toContain(
      'Sign in once and every runtime that uses it can launch.',
    );
    expect(view.container.textContent).toContain('No runtime uses this login yet.');
    expect(view.container.querySelector('[data-login-actions]')).toBeNull();
    expect(view.container.querySelector('[data-login-status] [data-login-usage]')).toBeNull();
    // The panel is headed by the name the page has, never by the tool alone.
    expect(text(view.container, '[data-login-sign-in] p')).toBe(`Sign in to ${text(view.container, 'h3')}`);
    await view.unmount();
  });
});

describe('an environment login', () => {
  const environment: LoginEnvironment = {
    preset: { id: 'zai-glm', label: 'GLM / Z.ai', docs: 'https://docs.z.ai/devpack/tool/claude' },
    variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['ZAI_API_KEY'], set: true }],
    quotaSource: 'zai-coding-plan',
    missingSecrets: [],
    test: { available: true, spends: 'nothing', note: 'Reads your quota. Spends nothing.' },
  };
  const { preset: _preset, ...noPreset } = environment;
  const glm = login({ id: 'glm-env', store: 'environment', email: undefined, environment });

  it('lists it by its provider and shows its file name under that', async () => {
    const view = await open([
      glm,
      login({ id: 'hand-env', harness: 'codex', harnesses: ['codex'], store: 'environment', email: undefined }),
      login({ id: 'hand-made', store: 'environment', email: undefined, environment: noPreset }),
    ]);
    const c = view.container;
    const row = must(c.querySelector('[data-login-row="glm-env"]'), 'the GLM row');
    const named = (id: string, part: string) =>
      c.querySelector(`[data-login-row="${id}"] [data-login-${part}]`)?.textContent;
    expect([named('glm-env', 'name'), named('glm-env', 'file')]).toEqual(['GLM / Z.ai', 'glm-env']);
    expect([named('hand-env', 'name'), named('hand-env', 'file')]).toEqual(['API key', 'hand-env']);
    expect(row.querySelector('[data-login-badges]')?.textContent).toBe('');
    expect(c.querySelector('[data-login-row="hand-made"] [data-login-environment-chip]')).toBeNull();
    expect(c.querySelector('[data-login-row="hand-env"] [data-login-badges]')?.textContent).toBe('');
    await view.unmount();
  });

  it('shows its provider quota in the list and on its page, in place of the 5-hour and weekly bars', async () => {
    const quoted = login({
      id: 'glm-env',
      store: 'environment',
      email: undefined,
      environment,
      usage: {
        fiveHour: { usedPercent: 64 },
        weekly: {},
        provider: {
          source: 'zai-coding-plan',
          via: 'endpoint',
          windows: [{ label: '5h', usedPercent: 64 }],
          exhausted: false,
          unverified: true,
          at: '2026-10-16T09:00:00.000Z',
        },
      },
    });
    const view = await open([quoted]);
    const row = must(view.container.querySelector('[data-login-row="glm-env"]'), 'the row');
    expect(row.querySelector('[data-provider-quota="endpoint"]')).not.toBeNull();
    expect(row.querySelector('[data-login-usage=""]')).toBeNull();
    await click(row, 'the row');
    expect(view.container.querySelector('[data-provider-quota-window="5h"]')?.textContent).toContain('64% used');
    await view.unmount();
  });

  it('shows its variables and its Test on its page', async () => {
    const view = await open([glm]);
    await click(view.container.querySelector('[data-login-row="glm-env"]'), 'the row');
    const panel = must(view.container.querySelector('[data-login-environment="glm-env"]'), 'the panel');
    expect(panel.textContent).toContain('${secret:ZAI_API_KEY} set ✓');
    expect(panel.querySelector('[data-login-test-run]')).not.toBeNull();
    await view.unmount();
  });
});

describe('an Ollama login', () => {
  const environment: LoginEnvironment = {
    preset: { id: 'ollama-codex', label: 'Ollama (local)', docs: 'https://docs.ollama.com' },
    variables: [],
    quotaSource: 'transcript-pricing',
    missingSecrets: [],
    test: { available: false, reason: 'Ollama is checked on the models panel.' },
  };
  const ollama = login({
    id: 'ollama-local',
    harness: 'codex',
    harnesses: ['codex'],
    store: 'environment',
    email: undefined,
    environment,
  });
  const only = (calls: readonly Call[]) => calls.filter(call => call.route === REFRESH);

  it('reads Ollama once when its page opens, lists what is installed, and asks again only on Check again', async () => {
    const calls: Call[] = [];
    let answer = n('not-running');
    const view = await open([ollama], calls, { [REFRESH]: () => answer });
    await click(view.container.querySelector('[data-login-row="ollama-local"]'), 'the row');
    const c = view.container;
    await until(() => c.querySelector('[data-local-models-panel="not-running"]') !== null, 'the panel');
    expect(only(calls)).toHaveLength(1);
    answer = n('found');
    await click(c.querySelector('[data-local-models-check]'), 'Check again');
    await until(() => c.querySelector('[data-local-models-panel="found"]') !== null, 'the found panel');
    expect(c.querySelectorAll('[data-local-model]')).toHaveLength(2);
    expect(only(calls)).toHaveLength(2);
    await view.unmount();
  });

  it('asks nothing on the list, nor on another login’s page', async () => {
    const glm = login({
      id: 'glm-env',
      store: 'environment',
      email: undefined,
      environment: { variables: [], quotaSource: 'transcript-pricing', missingSecrets: [], test: environment.test },
    });
    const calls: Call[] = [];
    const view = await open([ollama, glm], calls, { [REFRESH]: () => n('found') });
    await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(only(calls)).toHaveLength(0);
    await click(view.container.querySelector('[data-login-row="glm-env"]'), 'the row');
    await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
    expect(only(calls)).toHaveLength(0);
    expect(view.container.querySelector('[data-local-models-panel]')).toBeNull();
    await view.unmount();
  });
});

describe('a login that is gone', () => {
  it('says so and still shows the list', async () => {
    // A page open on a login that a later read no longer lists falls back to the list with the sentence.
    const calls: Call[] = [];
    let list = loginList(login(), login({ id: 'claude-b', email: 'b@example.com' }));
    const view = await mount(
      <SignInsTab client={scripted({ [LIST]: () => list, 'POST /v1/logins/:loginId/check': login() }, calls)} />,
    );
    await until(() => view.container.querySelector('[data-logins-tab]') !== null, 'the tab');
    await click(view.container.querySelector('[data-login-row="claude-b"]'), 'the row');
    list = loginList(login());
    await until(
      () =>
        !(view.container.querySelector('[data-login-actions] [data-change-submit]') as HTMLButtonElement | null)
          ?.disabled,
      'check',
    );
    await click(view.container.querySelector('[data-login-actions] [data-change-submit]'), 'Check now');
    await until(() => view.container.querySelector('[data-login-missing]') !== null, 'the missing sentence');
    expect(text(view.container, '[data-login-missing]')).toBe('That login is not on box any more.');
    expect(view.container.querySelectorAll('[data-login-row]')).toHaveLength(1);
    await view.unmount();
  });
});
