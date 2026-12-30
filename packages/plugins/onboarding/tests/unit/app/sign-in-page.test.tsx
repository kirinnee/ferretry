/**
 * THE "SIGN IN" PAGE: shown only when a ticked tool has no login that works; Ready rows need nothing; Sign in opens THAT tool's own
 * flow; a login that comes from a token file or the environment offers no Sign in; Next is refused while no ticked tool has a login
 * (Later is the shell's and never asks); the footer's Next is the one primary.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  mount,
  must,
} from '@ferretry/app/testing';
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ACCEPTED_LOGINS, SUBSCRIPTION_REFUSAL } from '@ferretry/plugin-ferretry-harness/contract';
import type { ReactNode } from 'react';
import type { HarnessView } from '../../../contract/index.ts';
import { copyTextOf } from '../../../app/features/sign-in/machine-sign-in.tsx';
import { type FlowOf, SignInPage } from '../../../app/features/sign-in/sign-in-page.tsx';
import type { FoundSetup } from '../../../app/features/found-setup/found-setup.ts';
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
  readonly commandOf?: (key: string) => Promise<string | undefined>;
  /** The daemon drives Antigravity's sign-in (its own panel is mounted). */
  readonly drivenAgy?: boolean;
  readonly readCount?: { tools: number };
  readonly tools?: readonly HarnessView[];
  readonly memory?: Record<string, unknown>;
  readonly logins?: () => ReturnType<typeof loginList>;
  readonly makeRuntimes?: (loginId: string) => Promise<BuiltinRuntimesAnswer>;
  readonly makeOwnRuntime?: (tool: { readonly key: string; readonly label: string }) => Promise<unknown>;
  readonly found?: FoundSetup | Error;
  readonly foundNothing?: true;
  readonly takeFound?: () => Promise<unknown>;
}

const opened: { row: string; way: string }[] = [];
/** Whether the daemon drives Antigravity's sign-in (its plugin fills a panel): off, the page falls back to the terminal steps alone. */
let drivenAgy = false;
let lastRefresh: (() => void) | undefined;
const flowOf: FlowOf = (row, way, refresh, extra): ReactNode => {
  lastRefresh = refresh;
  if (row.key === 'antigravity') return drivenAgy ? <div data-fake-driven="antigravity" /> : null;
  // One entry per change of (row, way): the page draws a flow every render, the count is of the flows that were OPENED.
  if (opened.at(-1)?.row !== row.key || opened.at(-1)?.way !== way) opened.push({ row: row.key, way });
  return <div data-fake-flow={`${row.key}:${way}`}>{extra}</div>;
};

const subscribers = new Set<() => void>();

const mountPage = async (options: Options = {}) => {
  opened.length = 0;
  drivenAgy = options.drivenAgy === true;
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
      {...(options.commandOf === undefined ? {} : { commandOf: options.commandOf })}
      {...(options.makeRuntimes === undefined ? {} : { makeRuntimes: options.makeRuntimes })}
      {...(options.makeOwnRuntime === undefined ? {} : { makeOwnRuntime: options.makeOwnRuntime })}
      {...(options.found === undefined && options.foundNothing === undefined
        ? {}
        : {
            readFound: async () => {
              if (options.found instanceof Error) throw options.found;
              return options.found;
            },
          })}
      {...(options.takeFound === undefined ? {} : { takeFound: options.takeFound })}
    />,
  );
  await settle();
  return { ...fake, current };
};

/** Lets queued work run: turns of the event loop, never a timer. */
const settle = (_ms = 20): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 10; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
  });
const row = (key: string): string => view?.container.querySelector(`[data-choice="${key}"]`)?.textContent ?? '';
const press = async (way: 'sign-in' | 'key' | 'found'): Promise<void> => {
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
    expect(row('codex')).toContain('Codex');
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

describe('the open row is prepared (the button rule: nothing to press before the lines)', () => {
  it("opens THAT tool's own sign-in as the page opens, once, and starts nothing for the other rows", async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(opened).toEqual([{ row: 'codex', way: 'sign-in' }]);
    expect(view?.container.querySelector('[data-fake-flow="codex:sign-in"]')).not.toBeNull();
    // The page draws no "Sign in" press of its own: the way to a key is the one quiet button.
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')).toBeNull();
  });

  it('"Use a key instead" opens that tool\'s keys, not its sign-in', async () => {
    await mountPage();
    await press('key');
    expect(opened.at(-1)).toEqual({ row: 'claude-code', way: 'key' });
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')?.textContent).toBe('Sign in instead');
  });

  it('the open row says only its name; the others are one low line: their name, and Ready where it is', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(row('codex')).toBe('Codex');
    expect(row('claude-code')).toContain('Ready');
  });

  it('a ready row names the account, never the login id', async () => {
    const named = sampleLogin('claude-login', {
      harness: 'claude-code',
      harnesses: ['claude-code'],
      email: 'anna@example.com',
      sharedWithTerminal: false,
    });
    await mountPage({ logins: () => loginList(named) });
    expect(row('claude-code')).toContain('Signed in as anna@example.com');
    expect(row('claude-code')).not.toContain('claude-login');
  });

  it('a flow opened on one row never follows the selection on to the next row when the first is done; the next opens prepared, once', async () => {
    const { current } = await mountPage();
    expect(opened).toEqual([{ row: 'claude-code', way: 'sign-in' }]);
    opened.length = 0;
    current.read = () => loginList(ready('claude-code'));
    await interact(() => {
      for (const notify of subscribers) notify();
    });
    await settle();
    // Codex is now the open row and is prepared like the first (once per visit): nothing of Claude's is drawn again.
    expect(opened.every(call => call.row === 'codex' && call.way === 'sign-in')).toBe(true);
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).toBeNull();
    expect(view?.container.querySelector('[data-fake-flow="codex:sign-in"]')).not.toBeNull();
  });

  it('choosing another row opens that row, never the previous flow', async () => {
    await mountPage();
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-choice="codex"] input'), 'codex').click(),
    );
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).toBeNull();
    expect(opened.at(-1)).toEqual({ row: 'codex', way: 'sign-in' });
  });

  it('a row seen again in the same visit shows its sign-in again (it was once "prepared once" and drew nothing: RED 1)', async () => {
    await mountPage();
    const click = (key: string) =>
      interact(() => must(view?.container.querySelector<HTMLElement>(`[data-choice="${key}"] input`), key).click());
    await click('codex');
    await click('claude-code');
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).not.toBeNull();
  });

  it('more than three other tools stand behind one closed line, "N more"', async () => {
    const others = ['a', 'b', 'c', 'd'].map(
      key => ({ key: `tool-${key}`, label: `Tool ${key}`, install: { found: false } }) as HarnessView,
    );
    await mountPage({
      tools: [CLAUDE, CODEX, ...others],
      memory: { agentsOn: ['claude-code', 'codex', ...others.map(tool => tool.key)].join(',') },
    });
    const more = must(view?.container.querySelector<HTMLDetailsElement>('[data-sign-in-more]'), 'the N more line');
    expect(more.querySelector('summary')?.textContent).toMatch(/^\d+ more$/);
    expect(more.open).toBe(false);
  });
});

describe('a login that comes from a token file or the environment', () => {
  it('says where it comes from and offers no Sign in; its keys open at once', async () => {
    await mountPage({ memory: { agentsOn: 'codex' }, logins: () => loginList(needs('codex', false)) });
    expect(row('codex')).toContain('This login comes from a token file.');
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')).toBeNull();
    expect(opened.at(-1)).toEqual({ row: 'codex', way: 'key' });
  });
});

describe('Next', () => {
  it('is DARK (disabled) while a ticked tool has no login, and one short line near it says what is missing', async () => {
    const { acts } = await mountPage();
    const act = acts.findLast(spec => spec !== null);
    expect(act?.label).toBe('Next');
    expect(act?.disabled).toBe(true);
    expect(view?.container.querySelector('[data-sign-in-missing]')?.textContent).toBe(
      'Sign in to Claude Code and Codex.',
    );
  });

  it("is the shell's own, lit, once every ticked tool has a login that works: the page hands nothing to the footer", async () => {
    const { acts } = await mountPage({ logins: () => loginList(ready('claude-code'), ready('codex')) });
    expect(acts.findLast(spec => spec !== null) ?? null).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-missing]')).toBeNull();
  });

  it("is refused while a ticked tool has no login, with the tools named, and Later (the shell's) never asks", async () => {
    const { held } = await mountPage();
    expect(held.save).not.toBeNull();
    await expect(held.save?.()).rejects.toThrow('Sign in to Claude Code and Codex, or press Skip for now.');
  });

  it('is lit the moment ONE ticked tool has a login that works: the other can be signed in later (the page stays: it was shown)', async () => {
    const { held, calls, current, acts } = await mountPage();
    expect(held.save).not.toBeNull();
    current.read = () => loginList(ready('claude-code'));
    await interact(() => {
      for (const notify of subscribers) notify();
    });
    await settle();
    expect(held.save).toBeNull();
    expect(calls.at(-1)).toBe('commit:clear');
    expect(calls).not.toContain('notNeeded');
    expect(acts.at(-1) ?? null).toBeNull();
    expect(row('claude-code')).toContain('Ready');
    expect(view?.container.querySelector('[data-sign-in-later]')?.textContent).toBe('Codex can wait.');
    expect(view?.container.querySelector('[data-sign-in-missing]')).toBeNull();
  });

  it('one of two ready: Next is lit from the start, goes on when pressed, and nothing is made for the open one', async () => {
    const { held, calls } = await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(held.save).toBeNull();
    expect(calls.filter(call => call !== 'ready' && !call.startsWith('commit'))).toEqual([]);
    expect(row('codex')).not.toContain('Ready');
  });

  it('a Ready row nobody chose is marked for the green check, and is not announced as checked (aria checked stays the choice only)', async () => {
    await mountPage({ logins: () => loginList(ready('claude-code')) });
    expect(view?.container.querySelector('[data-ready-check]')).not.toBeNull();
    const readyRow = view?.container.querySelector('[data-choice="claude-code"]');
    expect(readyRow?.getAttribute('data-status')).toBe('ready');
    expect(readyRow?.getAttribute('data-selected')).toBe('false');
    expect(view?.container.querySelector<HTMLInputElement>('[data-choice="claude-code"] input')?.checked).toBe(false);
    expect(view?.container.querySelector<HTMLInputElement>('[data-choice="codex"] input')?.checked).toBe(true);
  });

  it('is never held by a page that was passed over', async () => {
    const { held } = await mountPage({ logins: () => loginList(ready('claude-code'), ready('codex')) });
    expect(held.save).toBeNull();
  });

  it('the page draws no button of its own that answers it: the only button is the quiet way to a key', async () => {
    await mountPage();
    const labels = [...(view?.container.querySelectorAll('button:not([role="radio"])') ?? [])].map(
      button => button.textContent,
    );
    expect(labels).toEqual(['Use a key instead']);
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
      />,
    );
    await settle();
    expect(view.container.textContent).toContain('not allowed');
    expect(fake.calls).toEqual(['ready']);
    expect(fake.held.save).toBeNull();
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
  it('has a row with no key button; the machine steps are shown as the row opens and no flow is started', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED });
    await settle();
    expect(row('antigravity')).toBe('Antigravity');
    expect(view?.container.querySelector('[data-sign-in-way="key"]')).toBeNull();
    expect(view?.container.querySelector('[data-sign-in-command]')).not.toBeNull();
    expect(opened).toEqual([]);
  });

  it('as the row opens it shows the short name with a Copy button, the steps and the phone note; no flow is opened', async () => {
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED });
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
    await settle();
    expect(view?.container.querySelector('[data-sign-in-command]')).toBeNull();
    expect(view?.container.textContent).toContain('by its own command');
  });

  it('Check again reads the tools once more', async () => {
    const readCount = { tools: 0 };
    await mountPage({ tools: [AGY], memory: { agentsOn: 'antigravity' }, commandOf: async () => PINNED, readCount });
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
    await expect(held.save?.()).rejects.toThrow('Sign in to Codex, or press Skip for now.');
  });
});

describe('the built-in Ferretry row', () => {
  const FREE: HarnessView = {
    key: 'ferretry-free',
    label: 'Ferretry Free',
    accepts: [...ACCEPTED_LOGINS],
    subscriptionRefusal: SUBSCRIPTION_REFUSAL,
    install: { found: true, version: 'built in' },
  };
  const STRICT: HarnessView = { ...FREE, key: 'ferretry-strict', label: 'Ferretry Strict' };
  const memory = { agentsOn: 'ferretry-free,ferretry-strict' };

  it('offers only an API key: no Sign in button, and its keys open as the row does', async () => {
    await mountPage({ tools: [FREE, STRICT], memory });
    expect(row('ferretry')).toContain('Ferretry Free and Strict');
    expect(view?.container.querySelector('[data-sign-in-way="sign-in"]')).toBeNull();
    expect(opened.at(-1)).toEqual({ row: 'ferretry', way: 'key' });
  });

  it("shows the harness contract's subscription sentence, word for word", async () => {
    await mountPage({ tools: [FREE, STRICT], memory });
    expect(view?.container.querySelector('[data-sign-in-refusal]')?.textContent).toBe(SUBSCRIPTION_REFUSAL);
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

describe('a tool its own plugin signed in (Kiro) gets its runtime here too: a phone may have thrown its card away', () => {
  const KIRO: HarnessView = {
    key: 'kiro',
    label: 'Kiro',
    install: { found: true, version: '3.11.1' },
    accepts: [],
    ownSignIn: true,
    signIn: 'machine',
    signedIn: 'yes',
  };
  it('signed in when the page opens: the runtime is made, then the page is passed over', async () => {
    const made: unknown[] = [];
    const { calls } = await mountPage({
      tools: [KIRO],
      memory: { agentsOn: 'kiro' },
      makeOwnRuntime: async tool => void made.push(tool),
    });
    expect(made).toEqual([{ key: 'kiro', label: 'Kiro' }]);
    expect(calls).toEqual(['notNeeded']);
  });
  it('refused: the page is shown, and Next asks again and says why', async () => {
    const { calls, held } = await mountPage({
      tools: [KIRO],
      memory: { agentsOn: 'kiro' },
      makeOwnRuntime: async () => await Promise.reject(new Error('This device may not change setup.')),
    });
    expect(calls).toContain('ready');
    expect(calls).not.toContain('notNeeded');
    await expect(held.save?.()).rejects.toThrow('This device may not change setup.');
  });
  it('signed out: nothing is made', async () => {
    const made: unknown[] = [];
    await mountPage({
      tools: [{ ...KIRO, signedIn: 'no' }],
      memory: { agentsOn: 'kiro' },
      makeOwnRuntime: async tool => void made.push(tool),
    });
    expect(made).toEqual([]);
  });
});

describe('a missing tool whose card says it is here', () => {
  const OPENCODE: HarnessView = { key: 'opencode', label: 'OpenCode', install: { found: false, reason: 'not here' } };
  const tick = (clock: ManualClock, ms: number): Promise<void> =>
    interact(async () => {
      for (let left = ms; left > 0; left -= 10) {
        clock.advance(Math.min(10, left));
        for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
      }
    });

  it('asks the machine again a few times, until the row knows it too (the card said "here" before the daemon did)', async () => {
    const clock = installManualClock();
    try {
      const readCount = { tools: 0 };
      let refresh: (() => void) | undefined;
      let tools: readonly HarnessView[] = [OPENCODE];
      const fake = fakeStep({ agentsOn: 'claude-code,codex,opencode' });
      view = await mount(
        <SignInPage
          step={fake.step}
          readTools={async () => {
            readCount.tools += 1;
            return tools;
          }}
          readLogins={async () => loginList()}
          subscribe={() => () => undefined}
          flowOf={(row, _way, check) => {
            if (row.state.kind === 'missing') refresh = check;
            return <div data-fake-flow={row.key} />;
          }}
        />,
      );
      await tick(clock, 20);
      expect(refresh).toBeDefined();
      const first = readCount.tools;
      refresh?.();
      await tick(clock, 20);
      expect(readCount.tools).toBe(first + 1);
      // The row still says "not installed": it asks again after a second, and again after three.
      await tick(clock, 1000);
      expect(readCount.tools).toBe(first + 2);
      // The daemon knows now: the row is no longer missing, so the later asks stop.
      tools = [{ ...OPENCODE, install: { found: true, version: '1.0.0' } }];
      await tick(clock, 2100);
      const settled = readCount.tools;
      expect(settled).toBe(first + 3);
      await tick(clock, 20_000);
      expect(readCount.tools).toBe(settled);
    } finally {
      clock.restore();
    }
  });
});

describe('no open row is ever empty (sign-in page true, way 1: leave a row and come back)', () => {
  const click = (key: string) =>
    interact(() => must(view?.container.querySelector<HTMLElement>(`[data-choice="${key}"] input`), key).click());

  it('RED 1: open another row and come back: the first row draws its sign-in again, not nothing', async () => {
    await mountPage();
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).not.toBeNull();
    await click('codex');
    expect(view?.container.querySelector('[data-fake-flow="codex:sign-in"]')).not.toBeNull();
    await click('claude-code');
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).not.toBeNull();
    await click('codex');
    expect(view?.container.querySelector('[data-fake-flow="codex:sign-in"]')).not.toBeNull();
  });
});

describe('no open row is ever empty (way 2: the command answer has not come)', () => {
  it('RED 2: a machine tool whose command answer never comes still says something in its open box', async () => {
    await mountPage({
      tools: [AGY],
      memory: { agentsOn: 'antigravity' },
      commandOf: () => new Promise<string | undefined>(() => undefined),
    });
    await settle();
    const detail = view?.container.querySelector('[data-sign-in-detail="antigravity"]');
    expect(detail?.textContent ?? '').not.toBe('');
  });
});

describe('a tool whose sign-in the daemon can look at (Antigravity)', () => {
  it('seen signed in ALONE: the row says so, but the page is still shown once and Next is not lit by it', async () => {
    const { calls, acts } = await mountPage({
      tools: [{ ...AGY, signedIn: 'yes' }],
      memory: { agentsOn: 'antigravity' },
      commandOf: async () => PINNED,
    });
    expect(calls).not.toContain('notNeeded');
    expect(calls).toContain('ready');
    expect(row('antigravity')).toContain('Signed in on this computer');
    expect(acts.some(act => act?.disabled === true)).toBe(false);
  });

  it('seen signed in beside a tool that needs a login: it does NOT light Next by itself (the file is only seen)', async () => {
    const { acts } = await mountPage({
      tools: [CODEX, { ...AGY, signedIn: 'yes' }],
      memory: { agentsOn: 'codex,antigravity' },
    });
    expect(row('antigravity')).toContain('Signed in');
    expect(acts.at(-1)?.disabled).toBe(true);
  });

  it('cannot say: never held on Next, and says so instead of "can wait"', async () => {
    await mountPage({
      tools: [CODEX, { ...AGY, signedIn: 'unknown' }],
      memory: { agentsOn: 'codex,antigravity' },
      logins: () => loginList(ready('codex')),
      commandOf: async () => PINNED,
    });
    const text = view?.container.textContent ?? '';
    expect(text).toContain('Ferretry cannot see whether Antigravity is signed in.');
    expect(text).not.toContain('Antigravity can wait');
    // The reason is not a Mac's or a keyring's: the same words are true on Linux, where Ferretry also cannot look.
    expect(text).not.toMatch(/\bMac\b|macOS|keyring|keychain|Linux/i);
  });
});

describe('a command answer that never comes ends the wait', () => {
  it('after a few seconds the open box shows the plain steps with the short name (agy) and Check again, never a line that waits for ever', async () => {
    const clock = installManualClock();
    try {
      await mountPage({
        tools: [AGY],
        memory: { agentsOn: 'antigravity' },
        commandOf: () => new Promise<string | undefined>(() => undefined),
      });
      expect(view?.container.querySelector('[data-sign-in-reading]')).not.toBeNull();
      await interact(async () => {
        for (let left = 4100; left > 0; left -= 100) {
          clock.advance(100);
          for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
        }
      });
      expect(view?.container.querySelector('[data-sign-in-reading]')).toBeNull();
      expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
      expect(view?.container.textContent).toContain('Check again');
    } finally {
      clock.restore();
    }
  });
});

describe('one truth for the way (opened), sha 1b', () => {
  const click = (key: string) =>
    interact(() => must(view?.container.querySelector<HTMLElement>(`[data-choice="${key}"] input`), key).click());

  it('a tool installed on this very page: its command stands there (it was "Looking up…" for ever)', async () => {
    const options: Options = {
      tools: [{ ...AGY, install: { found: false, reason: 'not here' } }],
      memory: { agentsOn: 'antigravity' },
      commandOf: async () => PINNED,
    };
    await mountPage(options);
    expect(view?.container.querySelector('[data-sign-in-command]')).toBeNull();
    (options as { tools: readonly HarnessView[] }).tools = [AGY];
    await interact(async () => lastRefresh?.());
    await settle();
    expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
  });

  it('a tool installed on this page whose command answer never comes ends in the plain steps, not "Looking up…"', async () => {
    const clock = installManualClock();
    try {
      const options: Options = {
        tools: [{ ...AGY, install: { found: false, reason: 'not here' } }],
        memory: { agentsOn: 'antigravity' },
        commandOf: () => new Promise<string | undefined>(() => undefined),
      };
      await mountPage(options);
      (options as { tools: readonly HarnessView[] }).tools = [AGY];
      await interact(async () => lastRefresh?.());
      await settle();
      expect(view?.container.querySelector('[data-sign-in-reading]')).not.toBeNull();
      await interact(async () => {
        for (let left = 4100; left > 0; left -= 100) {
          clock.advance(100);
          for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
        }
      });
      expect(view?.container.querySelector('[data-sign-in-command]')?.textContent).toBe('agy');
    } finally {
      clock.restore();
    }
  });

  it('leave a row, come back, its login goes "checking": the SAME panel node stays (a flow under way is never taken off)', async () => {
    const { current } = await mountPage();
    await click('codex');
    await click('claude-code');
    const before = view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]');
    expect(before).not.toBeNull();
    current.read = () =>
      loginList(
        sampleLogin('claude-code-main', {
          harness: 'claude-code',
          harnesses: ['claude-code'],
          status: status('checking'),
        }),
      );
    await interact(() => {
      for (const notify of subscribers) notify();
    });
    await settle();
    expect(view?.container.querySelector('[data-fake-flow="claude-code:sign-in"]')).toBe(before ?? null);
  });

  it('the way the person chose is kept for each tool: a key for Claude is still a key after a look at Codex', async () => {
    await mountPage();
    await press('key');
    expect(view?.container.querySelector('[data-fake-flow="claude-code:key"]')).not.toBeNull();
    await click('codex');
    await click('claude-code');
    expect(view?.container.querySelector('[data-fake-flow="claude-code:key"]')).not.toBeNull();
  });
});

describe('a Claude Code that already runs somewhere', () => {
  const FOUND = { preset: 'amazon-bedrock', name: 'Amazon Bedrock', detail: 'profile acme' };
  const card = () => view?.container.querySelector('[data-sign-in-found]') ?? null;
  const taken = () =>
    sampleLogin('claude-amazon-bedrock', {
      harness: 'claude-code',
      harnesses: ['claude-code'],
      store: 'environment',
      label: 'Amazon Bedrock · acme',
      status: { ...status('ready'), label: 'Not tried yet', reason: 'not_checked_yet' },
    });

  it('stands in its row with one press, and no sign-in is started behind it', async () => {
    let list = loginList();
    let presses = 0;
    await mountPage({
      found: FOUND,
      logins: () => list,
      takeFound: async () => {
        presses += 1;
        list = loginList(taken());
      },
    });
    expect(card()?.textContent).toContain('Your Claude runs on Amazon Bedrock');
    expect(opened).toEqual([]);
    await press('found');
    await settle();
    expect(presses).toBe(1);
    expect(card()).toBeNull();
    expect(row('claude-code')).toContain('Amazon Bedrock · acme. Not tried yet');
  });

  it('still lets the person sign in instead', async () => {
    await mountPage({ found: FOUND });
    await press('sign-in');
    expect(card()).toBeNull();
    expect(opened).toEqual([{ row: 'claude-code', way: 'sign-in' }]);
  });

  it('says why it was not taken over, and keeps the press', async () => {
    await mountPage({
      found: FOUND,
      takeFound: async () => {
        throw new Error('This device may not change that.');
      },
    });
    await press('found');
    await settle();
    expect(card()?.textContent).toContain('This device may not change that.');
    expect(card()?.querySelector('[data-sign-in-way="found"]')).not.toBeNull();
  });

  it('with its key missing, leads to the keys', async () => {
    await mountPage({ found: { name: 'gate.example.test', lacksKey: 'command' } });
    expect(card()?.querySelector('[data-sign-in-way="found"]')).toBeNull();
    await press('key');
    expect(opened).toEqual([{ row: 'claude-code', way: 'key' }]);
  });

  it('that could not be read changes nothing: the sign-in is prepared as always', async () => {
    await mountPage({ found: new Error('no answer') });
    expect(card()).toBeNull();
    expect(opened).toEqual([{ row: 'claude-code', way: 'sign-in' }]);
  });
});

describe('a Bedrock that stands in the shell alone', () => {
  const line = () => view?.container.querySelector('[data-sign-in-shell]') ?? null;

  it('is asked for where the machine looked and found nothing, and leads to the keys', async () => {
    await mountPage({ foundNothing: true });
    expect(line()?.textContent).toContain('Do you use Bedrock from your shell?');
    await interact(() => must(line()?.querySelector('button') ?? null, 'the button').click());
    expect(opened.at(-1)).toEqual({ row: 'claude-code', way: 'key' });
    expect(line()).toBeNull();
  });

  it('is not asked for where nobody could look, or another tool is open', async () => {
    await mountPage({ found: new Error('no answer') });
    expect(line()).toBeNull();
    await view?.unmount();
    await mountPage({ foundNothing: true, memory: { agentsOn: 'codex' } });
    expect(line()).toBeNull();
  });
});
