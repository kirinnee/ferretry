/**
 * THE "SIGN IN" PAGE: shown only when a ticked tool has no login that works; Ready rows need nothing; Sign in opens THAT tool's own
 * flow; a login that comes from a token file or the environment offers no Sign in; Next is refused while a ticked tool has no login
 * (Later is the shell's and never asks); the footer's Next is the one primary.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ACCEPTED_LOGINS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import type { ReactNode } from 'react';
import type { HarnessView } from '../../../contract/index.ts';
import { copyTextOf } from '../../../app/features/sign-in/machine-sign-in.tsx';
import { type FlowOf, SignInPage } from '../../../app/features/sign-in/sign-in-page.tsx';
import type { PoolFiles } from '../../../app/features/sign-in/pool-files.ts';
import type { BuiltinRuntimesAnswer } from '../../../app/features/sign-in/builtin-runtimes.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const CLAUDE: HarnessView = { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } };
const CODEX: HarnessView = { key: 'codex', label: 'Codex', install: { found: true, version: '0.140.0' } };

const status = (word: 'ready' | 'needs_sign_in' | 'checking') => ({
  word,
  label: word,
  reason: word === 'ready' ? ('access_current' as const) : ('not_signed_in' as const),
  explanation: 'fixture',
  lastCheckInconclusive: false,
});
const ready = (harness: 'claude-code' | 'codex'): LoginView =>
  sampleLogin(`${harness}-main`, { harness, harnesses: [harness] });
const needs = (harness: 'claude-code' | 'codex', can = true): LoginView =>
  sampleLogin(`${harness}-main`, {
    harness,
    harnesses: [harness],
    status: status('needs_sign_in'),
    signIn: can ? { available: true } : { available: false, reason: 'This login comes from a token file.' },
  });
const loginList = (...logins: LoginView[]) => ({ format: 1 as const, machine: 'fixture', logins });

const fakeStep = (memory: Record<string, unknown>) => {
  const calls: string[] = [];
  const held: { save: (() => Promise<void>) | null } = { save: null };
  const acts: (StepAct | null)[] = [];
  const step = {
    ready: () => calls.push('ready'),
    notNeeded: () => calls.push('notNeeded'),
    skip: () => calls.push('skip'),
    done: () => calls.push('done'),
    segment: memory,
    remember: () => undefined,
    commit: (save: (() => Promise<void>) | null) => {
      calls.push(save === null ? 'commit:clear' : 'commit:hold');
      held.save = save;
    },
    act: (spec: StepAct | null) => acts.push(spec),
    busy: () => calls.push('busy'),
  } as unknown as StepHost;
  return { step, calls, held, acts };
};

interface Options {
  /** What each login's file names (`null`: no file of its own); a login not listed names none. */
  readonly pools?: Readonly<Record<string, 'personal' | 'work' | null>>;
  readonly commandOf?: (key: string) => Promise<string | undefined>;
  /** The daemon drives Antigravity's sign-in (its own panel is mounted). */
  readonly drivenAgy?: boolean;
  readonly readCount?: { tools: number };
  readonly tools?: readonly HarnessView[];
  readonly memory?: Record<string, unknown>;
  readonly logins?: () => ReturnType<typeof loginList>;
  readonly makeRuntimes?: (loginId: string) => Promise<BuiltinRuntimesAnswer>;
}

const opened: { row: string; way: string }[] = [];
/** Whether the daemon drives Antigravity's sign-in (its plugin fills a panel): off, the page falls back to the terminal steps alone. */
let drivenAgy = false;
const flowOf: FlowOf = (row, way): ReactNode => {
  if (row.key === 'antigravity') return drivenAgy ? <div data-fake-driven="antigravity" /> : null;
  opened.push({ row: row.key, way });
  return <div data-fake-flow={`${row.key}:${way}`} />;
};

const subscribers = new Set<() => void>();

const written: { loginId: string; pool: string }[] = [];
const mountPage = async (options: Options = {}) => {
  opened.length = 0;
  written.length = 0;
  drivenAgy = options.drivenAgy === true;
  const files: PoolFiles = {
    read: async id => (options.pools?.[id] === undefined ? undefined : options.pools[id]),
    set: async (loginId, pool) => {
      written.push({ loginId, pool });
      return 'applied';
    },
  };
  subscribers.clear();
  const fake = fakeStep(options.memory ?? { agentsOn: 'claude-code,codex' });
  const current = { read: options.logins ?? (() => loginList()) };
  view = await mount(
    <SignInPage
      step={fake.step}
      readTools={async () => {
        if (options.readCount !== undefined) options.readCount.tools += 1;
        return options.tools ?? [CLAUDE, CODEX];
      }}
      readLogins={async () => current.read()}
      subscribe={onChange => {
        subscribers.add(onChange);
        return () => subscribers.delete(onChange);
      }}
      flowOf={flowOf}
      pools={files}
      {...(options.commandOf === undefined ? {} : { commandOf: options.commandOf })}
      {...(options.makeRuntimes === undefined ? {} : { makeRuntimes: options.makeRuntimes })}
    />,
  );
  await settle();
  return { ...fake, current };
};

const settle = (ms = 20): Promise<void> => interact(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
const row = (key: string): string => view?.container.querySelector(`[data-choice="${key}"]`)?.textContent ?? '';
const press = async (way: 'sign-in' | 'key'): Promise<void> => {
  await interact(() => must(view?.container.querySelector<HTMLElement>(`[data-sign-in-way="${way}"]`), way).click());
};

describe('when the page is shown', () => {
  it('is passed over (notNeeded, nothing drawn, nothing held) when every ticked tool already has a login that works', async () => {
    const { calls } = await mountPage({ logins: () => loginList(ready('claude-code'), ready('codex')) });
    expect(calls).toEqual(['notNeeded']);
    expect(view?.container.textContent).toBe('');
  });

  it('is passed over when no ticked tool has an own flow', async () => {
    const { calls } = await mountPage({ memory: { agentsOn: '' } });
    expect(calls).toEqual(['notNeeded']);
  });

  it('is shown when a ticked tool has no login: ready() and one row per ticked tool', async () => {
    const { calls } = await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(calls).toContain('ready');
    expect(calls).not.toContain('notNeeded');
    expect(row('claude-code')).toContain('Ready');
    expect(row('codex')).toContain('Sign in');
  });

  it('draws no row for a tool that was not ticked', async () => {
    await mountPage({ memory: { agentsOn: 'codex' } });
    expect(view?.container.querySelector('[data-choice="claude-code"]')).toBeNull();
    expect(view?.container.querySelector('[data-choice="codex"]')).not.toBeNull();
  });
});

describe('Ready rows', () => {
  it('need nothing: no button, and no flow is opened for them', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    // Codex (the row that needs a login) is the one open: Claude's row draws no detail.
    expect(view?.container.querySelector('[data-sign-in-detail="claude-code"]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-detail="codex"]')).not.toBeNull();
  });
});

describe('Sign in and Use an API key', () => {
  it("opens THAT tool's own flow, and only on the press (nothing starts on its own)", async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(opened).toEqual([]);
    await press('sign-in');
    expect(opened.at(-1)).toEqual({ row: 'codex', way: 'sign-in' });
    expect(view?.container.querySelector('[data-fake-flow="codex:sign-in"]')).not.toBeNull();
  });

  it("Use an API key opens that tool's keys, not its sign-in", async () => {
    await mountPage();
    await press('key');
    expect(opened.at(-1)).toEqual({ row: 'claude-code', way: 'key' });
  });

  it('a flow opened on one row never follows the selection on to the next row when the first is done', async () => {
    const { current } = await mountPage();
    await press('sign-in');
    expect(opened.at(-1)).toEqual({ row: 'claude-code', way: 'sign-in' });
    opened.length = 0;
    current.read = () => loginList(ready('claude-code'));
    await interact(() => {
      for (const notify of subscribers) notify();
    });
    await settle();
    // Codex is now the open row, with its two ways to choose from: nothing of it was started for the person.
    expect(opened).toEqual([]);
    expect(view?.container.querySelector('[data-fake-flow]')).toBeNull();
    expect(view?.container.querySelectorAll('[data-sign-in-way]').length).toBe(2);
  });

  it('choosing another row opens that row, never the previous flow', async () => {
    await mountPage();
    await press('sign-in');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-choice="codex"] input'), 'codex').click(),
    );
    expect(view?.container.querySelector('[data-fake-flow]')).toBeNull();
    await press('sign-in');
    expect(opened.at(-1)).toEqual({ row: 'codex', way: 'sign-in' });
  });
});

describe('a login that comes from a token file or the environment', () => {
  it('says where it comes from and offers no Sign in; an API key is still offered', async () => {
    await mountPage({ memory: { agentsOn: 'codex' }, logins: () => loginList(needs('codex', false)) });
    expect(row('codex')).toContain('This login comes from a token file.');
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-way="key"]')).not.toBeNull();
  });
});

describe('Next', () => {
  it("is refused while a ticked tool has no login, with the tools named, and Later (the shell's) never asks", async () => {
    const { held } = await mountPage();
    expect(held.save).not.toBeNull();
    await expect(held.save?.()).rejects.toThrow('Sign in to Claude Code and Codex, or press Later.');
  });

  it('is released the moment every ticked tool has a login that works (the page stays: it was shown)', async () => {
    const { held, calls, current } = await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(held.save).not.toBeNull();
    current.read = () => loginList(ready('claude-code'), ready('codex'));
    await interact(() => {
      for (const notify of subscribers) notify();
    });
    await settle();
    expect(held.save).toBeNull();
    expect(calls.at(-1)).toBe('commit:clear');
    expect(calls).not.toContain('notNeeded');
    expect(row('codex')).toContain('Ready');
  });

  it('is never held by a page that was passed over', async () => {
    const { held } = await mountPage({ logins: () => loginList(ready('claude-code'), ready('codex')) });
    expect(held.save).toBeNull();
  });

  it('the page draws no button of its own that answers it: the only buttons are the two ways', async () => {
    await mountPage();
    const labels = [...(view?.container.querySelectorAll('button:not([role="radio"])') ?? [])].map(
      button => button.textContent,
    );
    expect(labels).toEqual(['Sign in', 'Use an API key']);
  });
});

describe('a login still being checked', () => {
  it('says so, offers nothing yet, and is not a way through', async () => {
    const checking = sampleLogin('claude-code-main', { status: status('checking') });
    const { held } = await mountPage({ memory: { agentsOn: 'claude-code' }, logins: () => loginList(checking) });
    expect(row('claude-code')).toContain('Checking this sign-in…');
    expect(view?.container.querySelector('[data-sign-in-way]')).toBeNull();
    expect(held.save).not.toBeNull();
  });
});

describe('a read that fails', () => {
  it('says why with Try again, holds nothing and does not pass the page over', async () => {
    const fake = fakeStep({ agentsOn: 'claude-code' });
    view = await mount(
      <SignInPage
        step={fake.step}
        readTools={async () => [CLAUDE]}
        readLogins={async () => {
          throw new Error('not allowed');
        }}
        subscribe={() => () => undefined}
        flowOf={flowOf}
        pools={{ read: async () => undefined, set: async () => 'applied' }}
      />,
    );
    await settle();
    expect(view.container.textContent).toContain('not allowed');
    expect(fake.calls).toEqual(['ready']);
    expect(fake.held.save).toBeNull();
  });
});

const segment = (loginId: string, pool: 'personal' | 'work'): HTMLElement =>
  must(
    view?.container.querySelector<HTMLElement>(`[data-pool-choice="${loginId}"] [data-segment="${pool}"]`),
    `${loginId} ${pool}`,
  );
const checked = (loginId: string): string[] =>
  [...(view?.container.querySelectorAll(`[data-pool-choice="${loginId}"] [aria-checked="true"]`) ?? [])].map(
    node => node.getAttribute('data-segment') ?? '',
  );

describe('Personal / Work on a login', () => {
  it('draws ONE two-way choice for each login that exists, nothing chosen, and writes nothing on its own', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(view?.container.querySelectorAll('[data-pool-choice]').length).toBe(1);
    const group = must(view?.container.querySelector('[data-pool-choice="claude-code-main"]'), 'group');
    expect([...group.querySelectorAll('[role="radio"]')].map(node => node.textContent)).toEqual(['Personal', 'Work']);
    expect(checked('claude-code-main')).toEqual([]);
    expect(written).toEqual([]);
  });

  it('draws none for a tool that has no login yet (the row says Sign in)', async () => {
    await mountPage({ memory: { agentsOn: 'codex' } });
    expect(view?.container.querySelector('[data-pool-choice]')).toBeNull();
  });

  it('shows the pool the login file already names', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')), pools: { 'claude-code-main': 'work' } });
    expect(checked('claude-code-main')).toEqual(['work']);
  });

  it('draws none for a login with no file of its own', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')), pools: { 'claude-code-main': null } });
    expect(view?.container.querySelector('[data-pool-choice]')).toBeNull();
  });

  it("a press writes that login's pool, once, and shows it chosen", async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    await interact(() => segment('claude-code-main', 'personal').click());
    await settle();
    expect(written).toEqual([{ loginId: 'claude-code-main', pool: 'personal' }]);
    expect(checked('claude-code-main')).toEqual(['personal']);
  });

  it('changing it writes the new pool', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')), pools: { 'claude-code-main': 'personal' } });
    await interact(() => segment('claude-code-main', 'work').click());
    await settle();
    expect(written).toEqual([{ loginId: 'claude-code-main', pool: 'work' }]);
  });

  it('a refused write says why, writes nothing more and leaves the choice as it was', async () => {
    const fake = fakeStep({ agentsOn: 'claude-code,codex' });
    view = await mount(
      <SignInPage
        step={fake.step}
        readTools={async () => [CLAUDE, CODEX]}
        readLogins={async () => loginList(ready('claude-code'))}
        subscribe={() => () => undefined}
        flowOf={flowOf}
        pools={{
          read: async () => undefined,
          set: async () => {
            throw new Error('the file changed');
          },
        }}
      />,
    );
    await settle();
    await interact(() => segment('claude-code-main', 'work').click());
    await settle();
    expect(view.container.querySelector('[data-pool-note]')?.textContent).toContain('the file changed');
    expect(checked('claude-code-main')).toEqual([]);
  });

  it('never blocks Next: choosing nothing, or choosing, leaves the hold exactly what the sign-ins say', async () => {
    const { held } = await mountPage({ logins: () => loginList(ready('claude-code')) });
    await expect(held.save?.()).rejects.toThrow('Sign in to Codex, or press Later.');
    await interact(() => segment('claude-code-main', 'work').click());
    await settle();
    await expect(held.save?.()).rejects.toThrow('Sign in to Codex, or press Later.');
  });

  it('is no second primary: the choice is radios, and the page still draws only the two ways as buttons', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    const buttons = [...(view?.container.querySelectorAll('button:not([role="radio"])') ?? [])];
    expect(buttons.map(button => button.textContent)).toEqual(['Sign in', 'Use an API key']);
  });
});

const PINNED = '/home/me/.ferretry/state/antigravity/downloads/agy/1.5.26/antigravity';
const AGY: HarnessView = {
  key: 'antigravity',
  label: 'Antigravity',
  signIn: 'machine',
  install: { found: true, version: '1.5.26' },
};

describe('a tool that signs in through its own CLI on this machine', () => {
  it('has a row with one button, Sign in; nothing is shown or started until the press', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' } });
    expect(row('antigravity')).toContain('Ferretry stores nothing');
    expect(row('antigravity')).toContain('Sign in');
    expect(view?.container.querySelector('[data-sign-in-way="key"]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-command]')).toBeNull();
    expect(opened).toEqual([]);
  });

  it('gets no Personal / Work choice: it holds no login of ours, so there is no file to mark', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' } });
    await press('sign-in');
    await settle();
    expect(view?.container.querySelector('[data-pool-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-pools]')).toBeNull();
    expect(written).toEqual([]);
  });

  it('on the press shows the short name with a Copy button, the steps and the phone note; no flow is opened', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED });
    await press('sign-in');
    await settle();
    expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
    expect(view?.container.querySelector('[data-onboarding-copy]')).not.toBeNull();
    expect(view?.container.textContent).toContain('open a terminal');
    expect(view?.container.textContent).toContain('From a phone: not yet, coming next.');
    expect(view?.container.textContent).toContain('Check again');
    expect(view?.container.querySelector('[data-sign-in-phone]')?.querySelector('button')).toBeNull();
    expect(opened).toEqual([]);
  });

  it('when the daemon drives the sign-in, its panel comes first and the terminal steps are folded beneath it, with no phone excuse', async () => {
    await mountPage({
      tools: [AGY],
      memory: { agentsOn: 'antigravity' },
      commandOf: async () => PINNED,
      drivenAgy: true,
    });
    await press('sign-in');
    await settle();
    const machine = must(view?.container.querySelector('[data-sign-in-machine]'), 'the machine sign-in');
    expect(machine.firstElementChild?.getAttribute('data-fake-driven')).toBe('antigravity');
    const terminal = must(machine.querySelector('[data-sign-in-terminal]'), 'the terminal fallback');
    expect(terminal.tagName).toBe('DETAILS');
    expect(terminal.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
    expect(machine.querySelector('[data-sign-in-phone]')).toBeNull();
    expect(machine.textContent).not.toContain('not yet, coming next');
  });

  it("when Ferretry installed it, the path is only behind 'Show full command' and is the full command Copy puts on the clipboard", async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED });
    await press('sign-in');
    await settle();
    const details = must(view?.container.querySelector('[data-sign-in-full]'), 'the disclosure');
    expect(details.querySelector('summary')?.textContent).toBe('Show full command');
    expect(details.querySelector('[data-sign-in-full-command]')?.textContent).toBe(PINNED);
    // The main text and the short name never carry the path.
    expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
    expect(copyTextOf('agy', PINNED)).toBe(PINNED);
  });

  it('copies a path with a space in single quotes so it runs as typed', () => {
    expect(copyTextOf('agy', '/Users/Jo Bloggs/agy')).toBe("'/Users/Jo Bloggs/agy'");
  });

  it('when the machine could not name a path, shows and copies the short name, and offers no full command', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => undefined });
    await press('sign-in');
    await settle();
    expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
    expect(view?.container.querySelector('[data-sign-in-full]')).toBeNull();
    expect(copyTextOf('agy', undefined)).toBe('agy');
  });

  it('says to run its own command when it knows no program name for the tool', async () => {
    await mountPage({
      tools: [{ ...AGY, key: 'other-machine-tool', label: 'Other' }],
      memory: { agentsOn: 'other-machine-tool' },
      commandOf: async () => undefined,
    });
    await press('sign-in');
    await settle();
    expect(view?.container.querySelector('[data-sign-in-command]')).toBeNull();
    expect(view?.container.textContent).toContain('by its own command');
  });

  it('Check again reads the tools once more', async () => {
    const readCount = { tools: 0 };
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED, readCount });
    await press('sign-in');
    await settle();
    const before = readCount.tools;
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-sign-in-check]'), 'check again').click(),
    );
    await settle();
    expect(readCount.tools).toBe(before + 1);
  });

  it('never holds Next on its own: nothing is committed, and the page still shows', async () => {
    const { held, calls } = await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' } });
    expect(calls).toContain('ready');
    expect(calls).not.toContain('notNeeded');
    expect(held.save).toBeNull();
  });

  it('beside a tool that does need a login, only that tool is named when Next is refused', async () => {
    const { held } = await mountPage({ tools: [AGY, CODEX], memory: { agentsOn: 'antigravity,codex' } });
    await expect(held.save?.()).rejects.toThrow('Sign in to Codex, or press Later.');
  });
});

describe('the built-in Ferretry row', () => {
  const FREE: HarnessView = {
    key: 'ferretry-free',
    label: 'Ferretry (free)',
    accepts: [...ACCEPTED_LOGINS],
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    install: { found: true, version: 'built in' },
  };
  const STRICT: HarnessView = { ...FREE, key: 'ferretry-strict', label: 'Ferretry (strict)' };
  const memory = { agentsOn: 'ferretry-free,ferretry-strict' };

  it('offers only an API key: no Sign in button, and the way it opens is the keys', async () => {
    await mountPage({ tools: [FREE, STRICT], memory });
    expect(row('ferretry')).toContain('Ferretry (built in)');
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-way="key"]')).not.toBeNull();
    await press('key');
    expect(opened.at(-1)).toEqual({ row: 'ferretry', way: 'key' });
  });

  it("shows the harness contract's subscription sentence, word for word", async () => {
    await mountPage({ tools: [FREE, STRICT], memory });
    expect(view?.container.querySelector('[data-sign-in-refusal]')?.textContent).toBe(SUBSCRIPTION_REFUSAL);
  });

  it('keeps the Personal / Work choice for a key login that drives it', async () => {
    const keyLogin = sampleLogin('ferretry-key', {
      harness: 'codex',
      harnesses: ['ferretry-free', 'ferretry-strict'] as never,
      status: status('needs_sign_in'),
    });
    await mountPage({
      tools: [FREE, STRICT],
      memory,
      logins: () => loginList(keyLogin),
    });
    expect(view?.container.querySelector('[data-sign-in-pools]')).not.toBeNull();
  });

  describe('Next makes its runtimes', () => {
    const keyLogin = (word: 'ready' | 'needs_sign_in') =>
      sampleLogin('ferretry-key', {
        harness: 'codex',
        harnesses: ['ferretry-free', 'ferretry-strict'] as never,
        status: status(word),
      });
    /** The page opens with no key (so it is shown), then the person adds one: the row turns Ready and Next is the answer that makes the runtimes. */
    const addKey = async (makeRuntimes: (loginId: string) => Promise<BuiltinRuntimesAnswer>) => {
      const mounted = await mountPage({ tools: [FREE, STRICT], memory, makeRuntimes });
      await expect(mounted.held.save?.()).rejects.toThrow('Sign in');
      mounted.current.read = () => loginList(keyLogin('ready'));
      await interact(async () => {
        for (const notify of subscribers) notify();
      });
      await settle();
      return mounted;
    };

    it('with a key login that works, Next makes the runtimes for THAT login', async () => {
      const asked: string[] = [];
      const { held } = await addKey(async loginId => {
        asked.push(loginId);
        return { kind: 'made', names: ['ferretry-strict'] };
      });
      expect(asked).toEqual([]);
      await held.save?.();
      expect(asked).toEqual(['ferretry-key']);
    });

    it("a refusal stops Next and says the daemon's own sentence", async () => {
      const { held } = await addKey(async () => ({ kind: 'refused', sentence: 'This device may not change setup.' }));
      await expect(held.save?.()).rejects.toThrow('This device may not change setup.');
    });

    it('with no key login (Later), nothing is held and nothing is made', async () => {
      const asked: string[] = [];
      const { held } = await mountPage({
        tools: [FREE, STRICT],
        memory,
        makeRuntimes: async loginId => {
          asked.push(loginId);
          return { kind: 'later' };
        },
      });
      expect(asked).toEqual([]);
      // Next is refused (the page asks for a key); nothing was made, and Later is the shell's, which never reaches this page.
      await expect(held.save?.()).rejects.toThrow();
      expect(asked).toEqual([]);
    });
  });

  it('draws nothing for a row that is not offered (the stub): the page is passed over', async () => {
    const stub = { ...FREE, install: { found: false as const, reason: 'not built yet' } };
    const { calls } = await mountPage({
      tools: [stub, { ...stub, key: 'ferretry-strict' }],
      memory,
    });
    expect(calls).toEqual(['notNeeded']);
    expect(view?.container.textContent).toBe('');
  });
});
