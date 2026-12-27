/**
 * THE "WHICH AI TOOLS" PAGE: a ChoiceList of the registry's harnesses in two groups, ticked iff installed, one value line per row
 * ("Checking…" until the daemon's install fact arrives, then ONE re-read), install-on-Next for exactly the ticked + not installed +
 * installable tools, a status line, and one primary (the footer's Next, which this page never draws). Choosing writes nothing: the
 * page only remembers, in the run's memory.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  must,
  installManualClock,
  type ManualClock,
} from '@ferretry/app/testing';
import type { StepHost } from '@ferretry/kernel/contract';
import type { ToolInstallProgress } from '@ferretry/plugin-runtimes/contract';
import { SaidOnPage } from '../../../app/features/setup-flow/held-save.ts';
import { AgentsPage, InstallFailure, type InstallTarget } from '../../../app/features/agents/agents-page.tsx';
import { type Harness, type HostTool, type Provider, hostToolsOf } from '../../../app/features/agents/agents-model.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const CLAUDE: Harness = { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } };
const CODEX_MISSING: Harness = {
  key: 'codex',
  label: 'Codex',
  install: { found: false, reason: 'Codex is not on this computer' },
};
const INSTALLED: readonly Harness[] = [CLAUDE, CODEX_MISSING];

const PROVIDERS: readonly Provider[] = [
  { id: 'alpha-ai', label: 'Alpha AI', harnesses: ['claude-code'] },
  { id: 'beta-ai', label: 'Beta AI', harnesses: ['claude-code', 'codex'] },
];

const HOSTS = hostToolsOf({
  codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
} as never);

const held: { save: (() => Promise<void>) | null } = { save: null };
const acts: string[] = [];
/** What the page said in the heading (`StepHost.say`), in order. */
const said: ({ title?: string; line?: string } | null)[] = [];

const fakeStep = () => {
  held.save = null;
  acts.length = 0;
  said.length = 0;
  const calls: string[] = [];
  const memory: Record<string, unknown> = {};
  const step = {
    ready: () => calls.push('ready'),
    segment: memory,
    remember: (patch: Record<string, unknown>) => Object.assign(memory, patch),
    done: () => calls.push('done'),
    skip: () => calls.push('skip'),
    notNeeded: () => calls.push('notNeeded'),
    commit: (save: (() => Promise<void>) | null) => {
      calls.push(save === null ? 'commit:clear' : 'commit:hold');
      held.save = save;
    },
    busy: () => calls.push('busy'),
    next: () => calls.push('next'),
    say: (words: { title?: string; line?: string } | null) => said.push(words),
    act: (spec: { disabled?: boolean } | null) =>
      acts.push(spec === null ? 'cleared' : spec.disabled === true ? 'next-off' : 'next-on'),
  } as unknown as StepHost;
  return { step, calls, memory };
};

interface Options {
  readonly read?: () => Promise<readonly Provider[]>;
  readonly list?: () => Promise<readonly Harness[]>;
  readonly hosts?: Readonly<Record<string, HostTool>>;
  readonly install?: (targets: readonly InstallTarget[]) => Promise<void>;
  readonly recheckMs?: number;
  readonly lookMs?: number;
  readonly readProgress?: () => Promise<ToolInstallProgress>;
  readonly slowMs?: number;
}

const mountPage = async (options: Options = {}) => {
  const fake = fakeStep();
  view = await mount(
    <AgentsPage
      step={fake.step}
      readHarnesses={options.list ?? (async () => INSTALLED)}
      readProviders={options.read ?? (async () => PROVIDERS)}
      hosts={options.hosts ?? HOSTS}
      {...(options.install === undefined ? {} : { install: options.install })}
      {...(options.recheckMs === undefined ? {} : { recheckMs: options.recheckMs })}
      {...(options.lookMs === undefined ? {} : { lookMs: options.lookMs })}
      {...(options.readProgress === undefined ? {} : { readProgress: options.readProgress, progressMs: 20 })}
      {...(options.slowMs === undefined ? {} : { slowMs: options.slowMs })}
    />,
  );
  return fake;
};

/** Next pressed. A save that installs starts the install and stays on the page (a SaidOnPage, nothing said above Next): the install goes on in the background, on the installing page. */
const press = async (): Promise<void> => {
  try {
    await held.save?.();
  } catch (error) {
    if (!(error instanceof SaidOnPage)) throw error;
  }
};

const box = (name: string): HTMLInputElement =>
  must(view?.container.querySelector<HTMLInputElement>(`[data-choice="${name}"] input`), name);
const rowText = (name: string): string => view?.container.querySelector(`[data-choice="${name}"]`)?.textContent ?? '';
const pageText = (): string => view?.container.textContent ?? '';
const rows = (): (string | null)[] =>
  [...(view?.container.querySelectorAll('[data-choice]') ?? [])].map(row => row.getAttribute('data-choice'));
/** The page's timers are a manual clock in every test here: `settle(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(() => {
  pageClock?.restore();
  pageClock = null;
});
const settle = (ms = 30): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      pageClock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

describe('Which AI tools should your ferrets use?', () => {
  it('lists the registry in ONE list with no group words: installed or not changes only what a row says', async () => {
    await mountPage();
    expect(rows()).toEqual(['claude-code', 'codex']);
    expect(
      [...(view?.container.querySelectorAll('[data-group]') ?? [])].map(group => group.getAttribute('data-group')),
    ).toEqual(['tools']);
    expect(view?.container.textContent).not.toContain('On this computer');
    expect(view?.container.textContent).not.toContain('More tools');
    expect(view?.container.textContent).not.toContain('Built in');
  });

  it('keeps every tool in the one tool order, an uninstalled one between installed ones', async () => {
    const missing = (key: string, label: string): Harness => ({
      key,
      label,
      install: { found: false, reason: `${label} is not installed` },
    });
    await mountPage({
      list: async () => [
        missing('opencode', 'OpenCode'),
        missing('antigravity', 'Google Antigravity'),
        INSTALLED[0] as Harness,
        missing('kiro', 'Kiro'),
        { key: 'ferretry-strict', label: 'Ferretry Strict', install: { found: true, version: '5' } },
        { key: 'ferretry-free', label: 'Ferretry Free', install: { found: true, version: '5' } },
      ],
    });
    expect(rows()).toEqual(['claude-code', 'antigravity', 'kiro', 'opencode', 'ferretry-free', 'ferretry-strict']);
  });

  it('ticks a tool iff it is installed: Claude Code is, Codex (not installed) is not', async () => {
    await mountPage();
    expect(box('claude-code').checked).toBe(true);
    expect(box('codex').checked).toBe(false);
  });

  it('ticks nothing while no install fact has arrived, and says "Checking…" on that row', async () => {
    const { memory } = await mountPage({
      list: async () => [{ key: 'claude-code', label: 'Claude Code' }, CODEX_MISSING],
      recheckMs: 600_000,
    });
    expect(box('claude-code').checked).toBe(false);
    expect(rowText('claude-code')).toContain('Checking…');
    expect(rowText('codex')).not.toContain('Checking…');
    expect(memory).toMatchObject({ agentsOn: '', agentsOff: 'claude-code,codex' });
  });

  it('asks the registry ONCE more for a row still being checked, and the fact (and its tick) arrives with that read', async () => {
    let reads = 0;
    const { memory } = await mountPage({
      list: async () => {
        reads += 1;
        return reads === 1 ? [{ key: 'claude-code', label: 'Claude Code' }, CODEX_MISSING] : INSTALLED;
      },
      recheckMs: 10,
    });
    expect(rowText('claude-code')).toContain('Checking…');
    await settle();
    expect(reads).toBe(2);
    expect(rowText('claude-code')).toContain('Installed 2.1.0');
    expect(rowText('claude-code')).not.toContain('Checking…');
    expect(box('claude-code').checked).toBe(true);
    expect(memory).toMatchObject({ agentsOn: 'claude-code', agentsOff: 'codex' });
    // Every fact is known now: a long wait asks nothing more.
    await settle(60);
    expect(reads).toBe(2);
  });

  it('a second answer that is still absent stays "Checking…" and the page keeps asking', async () => {
    let reads = 0;
    await mountPage({
      list: async () => {
        reads += 1;
        return [{ key: 'claude-code', label: 'Claude Code' }];
      },
      recheckMs: 10,
    });
    await settle(200);
    expect(reads).toBeGreaterThan(3);
    expect(rowText('claude-code')).toContain('Checking…');
  });

  it('while a row has no fact, Next is held with "Still checking" words, and goes on once every fact is known', async () => {
    let reads = 0;
    await mountPage({
      list: async () => {
        reads += 1;
        return [{ key: 'claude-code', label: 'Claude Code' }, CODEX_MISSING];
      },
      recheckMs: 10,
    });
    await expect(held.save?.()).rejects.toThrow(/Still checking/);
    await settle(80);
    expect(reads).toBeGreaterThan(2);
    expect(box('claude-code').checked).toBe(false);
    await expect(held.save?.()).rejects.toThrow(/Still checking/);
  });

  it('reads nothing a second time when every fact was there at once', async () => {
    let reads = 0;
    await mountPage({
      list: async () => {
        reads += 1;
        return INSTALLED;
      },
      recheckMs: 10,
    });
    await settle(60);
    expect(reads).toBe(1);
  });

  it('draws the recommended tool with ONE pill (Recommended) and every other row with its state', async () => {
    await mountPage();
    const pills = (name: string): string[] =>
      [...(view?.container.querySelectorAll(`[data-choice="${name}"] .fy-cl__pill`) ?? [])].map(
        pill => pill.textContent ?? '',
      );
    expect(pills('claude-code')).toEqual(['Recommended']);
    expect(pills('codex')).toEqual(['Not installed']);
  });

  it('never says npm anywhere on the page, whatever the plan or the harness sentence', async () => {
    await mountPage({
      hosts: hostToolsOf({
        codex: {
          stage: 'not-installed',
          install: { kind: 'runnable', command: 'npm install -g @openai/codex', pinned: true },
        },
      } as never),
      list: async () => [CLAUDE, { ...CODEX_MISSING, accepts: ['openai', 'api-key'] }],
    });
    expect(rowText('codex')).toContain('Downloads the official release, checked first');
    expect(pageText().toLowerCase()).not.toContain('npm');
  });

  it('shows Antigravity as it really is: Not installed, the harness sentence, and not pickable (no Ferretry install step)', async () => {
    await mountPage({
      list: async () => [
        CLAUDE,
        {
          key: 'antigravity',
          label: 'Antigravity',
          accepts: [],
          install: {
            found: false,
            reason: 'Needs a Google sign-in · install it yourself: antigravity.google/download',
          },
        },
      ],
      hosts: {},
    });
    expect(rowText('antigravity')).toContain('Antigravity');
    expect(rowText('antigravity')).toContain('Not installed');
    expect(rowText('antigravity')).toContain(
      'Needs a Google sign-in · install it yourself: antigravity.google/download',
    );
    expect(box('antigravity').disabled).toBe(true);
  });

  it('shows Antigravity as Installed once the daemon finds it, and ticks it', async () => {
    await mountPage({
      list: async () => [
        CLAUDE,
        { key: 'antigravity', label: 'Antigravity', install: { found: true, version: '1.5.24' } },
      ],
      hosts: {},
    });
    expect(rowText('antigravity')).toContain('Installed');
    expect(rowText('antigravity')).toContain('Installed 1.5.24');
    expect(box('antigravity').checked).toBe(true);
  });

  it('says it is ready at once, and remembers Claude only: nothing is written by drawing it', async () => {
    const { calls, memory } = await mountPage();
    expect(calls).toEqual(['ready']);
    expect(memory).toMatchObject({ agentsOn: 'claude-code', agentsOff: 'codex' });
  });

  it('draws no 2-up grid, and no button of its own (Next is the one primary, drawn by the flow)', async () => {
    await mountPage();
    expect(view?.container.querySelector('[data-choice-list]')?.getAttribute('data-layout')).toBe('list');
    expect(view?.container.querySelectorAll('button.kt-btn--primary, [data-variant="primary"]').length).toBe(0);
  });

  it('the status line counts the pick and names who signs in next', async () => {
    await mountPage({
      hosts: hostToolsOf({
        'claude-code': { stage: 'ready', install: null },
        codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
      } as never),
    });
    const line = (): string => view?.container.querySelector('[data-agent-status]')?.textContent ?? '';
    expect(line()).toBe('1 selected');
    await interact(() => box('codex').click());
    expect(line()).toBe('2 selected · Codex signs in next');
  });

  it('remembers each tick in the order the run walks them', async () => {
    const { memory } = await mountPage();
    await interact(() => box('codex').click());
    expect(memory).toMatchObject({ agentsOn: 'claude-code,codex', agentsOff: '' });
    await interact(() => box('claude-code').click());
    expect(memory).toMatchObject({ agentsOn: 'codex', agentsOff: 'claude-code' });
  });

  it("keeps the person's own choice when a later read brings facts", async () => {
    let reads = 0;
    const { memory } = await mountPage({
      list: async () => {
        reads += 1;
        return reads === 1 ? [{ key: 'claude-code', label: 'Claude Code' }, CODEX_MISSING] : INSTALLED;
      },
      recheckMs: 30,
    });
    await interact(() => box('codex').click());
    await settle(80);
    expect(box('claude-code').checked).toBe(false);
    expect(box('codex').checked).toBe(true);
    expect(memory).toMatchObject({ agentsOn: 'codex' });
  });
});

describe('Next installs what was ticked, and only that', () => {
  it('installs a ticked, not installed, installable tool: Next runs the install with the command the plan showed', async () => {
    const calls: string[][] = [];
    const { calls: step } = await mountPage({
      install: async targets => {
        calls.push(targets.map(target => `${target.harness.key}:${target.command}`));
      },
    });
    expect(step).toEqual(['ready']);
    await interact(() => box('codex').click());
    expect(step).toEqual(['ready', 'commit:hold']);
    await interact(async () => {
      await press();
    });
    expect(calls).toEqual([['codex:install codex']]);
  });

  it('CHANGED ROW (was: "shows Installing… on the row"): after Next the list is GONE and the installing page says Installing for the tool; a plain failure comes back to the list with its sentence', async () => {
    let fail: (error: Error) => void = () => undefined;
    await mountPage({
      install: () => new Promise<void>((_, reject) => (fail = reject)),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(30);
    // The list and the installing never stand together: the choices are gone, the row says ONE word.
    expect(view?.container.querySelector('[data-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-install-item="codex"]')?.textContent).toContain('Codex');
    expect(view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe(
      'Installing',
    );
    expect(acts.at(-1)).toBe('next-off');
    await interact(async () => {
      fail(new Error('Codex could not be installed: needs admin'));
    });
    await settle(60);
    expect(pageText()).toContain('could not be installed');
    expect(rowText('codex')).not.toContain('Installing…');
  });

  it("CHANGED ROW (was: the steps list): the row says one word of the daemon's step, 'What runs' holds how it is installed, and a number only when both are known", async () => {
    let stage: ToolInstallProgress['items'][number]['stage'] = 'installing';
    let bytes: { received: number; total: number } | undefined;
    let finish: () => void = () => undefined;
    let started = false;
    await mountPage({
      install: () => {
        started = true;
        return new Promise<void>(resolve => (finish = resolve));
      },
      readProgress: async () => ({
        running: started,
        items: [
          {
            harness: 'codex',
            how: 'Download Codex 1.0 from its official release.',
            stage,
            ...(bytes === undefined ? {} : { bytes }),
          },
        ],
      }),
    });
    expect(view?.container.querySelector('[data-install-item]')).toBeNull();
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(80);
    const word = (): string | undefined =>
      view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent ?? undefined;
    expect(word()).toBe('Installing');
    // Not known: the word and the spinner, no number and no bar.
    expect(view?.container.querySelector('[data-install-item="codex"] [role="progressbar"]')).toBeNull();
    expect(pageText()).not.toMatch(/\d+ ?%/);
    expect(view?.container.querySelector('[data-installing-runs]')?.textContent).toContain(
      'Download Codex 1.0 from its official release.',
    );
    bytes = { received: 84_000_000, total: 169_000_000 };
    await settle(80);
    expect(word()).toBe('84 of 169 MB');
    expect(view?.container.querySelector('[data-install-item="codex"] [role="progressbar"]')).not.toBeNull();
    bytes = undefined;
    stage = 'checking';
    await settle(80);
    expect(word()).toBe('Checking');
    await interact(async () => {
      finish();
    });
  });

  it("says why a tool failed in the installer's own sentence, with a Retry that installs that tool again and reads the registry", async () => {
    const sentence = 'Codex could not be installed: The download is not the release this version expects.';
    let installs = 0;
    let installedNow = false;
    await mountPage({
      list: async () =>
        installedNow ? [CLAUDE, { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } }] : INSTALLED,
      install: async () => {
        installs += 1;
        if (installs === 1) throw new Error(sentence);
        installedNow = true;
      },
      readProgress: async () => ({
        running: false,
        items: [
          installedNow
            ? { harness: 'codex', how: 'Download Codex.', stage: 'done' }
            : { harness: 'codex', how: 'Download Codex.', stage: 'failed', sentence },
        ],
      }),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    await settle(60);
    expect(view?.container.querySelector('[data-install-failed]')?.textContent).toBe(sentence);
    expect(view?.container.querySelector('[data-install-steps]')).toBeNull();
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-retry="codex"]'), 'Retry').click(),
    );
    await settle(80);
    expect(installs).toBe(2);
    expect(view?.container.querySelector('[data-install-item="codex"]')).toBeNull();
    expect(rowText('codex')).toContain('Installed 1.0.0');
  });

  it('an install that failed is said ONCE, in its card (with how to do it yourself): the save is a SaidOnPage, never a second line above Next', async () => {
    const short = 'Codex could not be installed: The download is not the release this version expects.';
    const whole = `${short} To do it yourself, run: npm install --global codex`;
    await mountPage({
      install: async () => {
        throw new InstallFailure([{ harness: 'codex', sentence: whole }]);
      },
      readProgress: async () => ({
        running: false,
        items: [{ harness: 'codex', how: 'Download Codex.', stage: 'failed', sentence: short }],
      }),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    await settle(60);
    // CHANGED ROW (installing page): the failed row says the SHORT reason; the whole sentence (with how to do it yourself) is behind "Why".
    expect(view?.container.querySelector('[data-install-failed]')?.textContent).toBe(short);
    expect(view?.container.querySelector('[data-install-whole] p')?.textContent).toBe(whole);
  });

  it('a failed install offers "Go on without Codex" while another ticked tool is here: it unticks the failed tool and holds nothing to install', async () => {
    const sentence = 'Codex could not be installed: needs admin.';
    await mountPage({
      list: async () => INSTALLED,
      install: async () => {
        throw new Error(sentence);
      },
      readProgress: async () => ({
        running: false,
        items: [{ harness: 'codex', how: 'Download Codex.', stage: 'failed', sentence }],
      }),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    await settle(60);
    const goOn = view?.container.querySelector<HTMLElement>('[data-install-go-on="codex"]');
    expect(goOn?.textContent).toBe('Go on without Codex');
    await interact(() => must(goOn, 'Go on').click());
    await settle(30);
    expect(view?.container.querySelector('[data-install-item="codex"]')).toBeNull();
    expect(box('codex').checked).toBe(false);
    expect(held.save).toBeNull();
  });

  it('a failed install offers no "Go on without" when no other ticked tool is on the machine', async () => {
    const sentence = 'Codex could not be installed: needs admin.';
    await mountPage({
      list: async () => [
        { ...CLAUDE, install: { found: false as const, reason: 'Claude Code is not on this computer' } },
        CODEX_MISSING,
      ],
      install: async () => {
        throw new Error(sentence);
      },
      readProgress: async () => ({
        running: false,
        items: [{ harness: 'codex', how: 'Download Codex.', stage: 'failed', sentence }],
      }),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    await settle(60);
    expect(view?.container.querySelector('[data-install-failed]')).not.toBeNull();
    // CHANGED ROW (the ways out): with no other tool here the second button is "Choose another", never "Go on without" (see the ways out below).
    expect(view?.container.querySelector('[data-install-go-on]')?.textContent).toBe('Choose another');
  });

  it('finds an install that is already running (a reload, a second device): shows its steps, keeps Next off, starts no second one, and lets go when it ends', async () => {
    let finished = false;
    let installs = 0;
    await mountPage({
      list: async () =>
        finished ? [CLAUDE, { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } }] : INSTALLED,
      install: async () => {
        installs += 1;
      },
      readProgress: async () =>
        finished
          ? { running: false, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'done' }] }
          : { running: true, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }] },
    });
    await settle(60);
    expect(view?.container.querySelector('[data-install-item="codex"]')?.getAttribute('data-install-stage')).toBe(
      'installing',
    );
    expect(acts.at(-1)).toBe('next-off');
    expect(view?.container.querySelector('[data-install-retry]')).toBeNull();
    expect(installs).toBe(0);
    finished = true;
    await settle(120);
    expect(acts.at(-1)).toBe('cleared');
    expect(view?.container.querySelector('[data-install-item="codex"]')).toBeNull();
    expect(rowText('codex')).toContain('Installed 1.0.0');
    expect(installs).toBe(0);
  });

  it('an install found running is never given up on by a timer: a slow download keeps Next off and offers no Retry (a second installer would run beside it)', async () => {
    let installs = 0;
    await mountPage({
      install: async () => {
        installs += 1;
      },
      readProgress: async () => ({
        running: true,
        items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }],
      }),
    });
    await settle(400);
    expect(acts.at(-1)).toBe('next-off');
    expect(view?.container.querySelector('[data-install-retry]')).toBeNull();
    expect(installs).toBe(0);
  });

  it('an install that stays on one step frees Next with true words, keeps asking, offers no Retry, and the page remembers what was still installing', async () => {
    let installs = 0;
    const fake = await mountPage({
      install: async () => {
        installs += 1;
      },
      slowMs: 200,
      readProgress: async () => ({
        running: true,
        items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }],
      }),
    });
    await settle(60);
    expect(acts.at(-1)).toBe('next-off');
    expect(fake.memory.stillInstalling).toBe('codex');
    await settle(400);
    expect(acts.at(-1)).toBe('cleared');
    expect(view?.container.querySelector('[data-install-note]')?.textContent).toBe(
      'Still installing. You can go on; Codex is added when it is ready.',
    );
    expect(view?.container.querySelector('[data-install-retry]')).toBeNull();
    expect(installs).toBe(0);
    // Next goes on and installs nothing: the save answers without a request.
    await interact(async () => {
      await press();
    });
    expect(installs).toBe(0);
  });

  it('progress that cannot be read for a while says so, frees Next, and Try again reads (never installs)', async () => {
    let fails = false;
    let reads = 0;
    let installs = 0;
    await mountPage({
      install: async () => {
        installs += 1;
      },
      slowMs: 200,
      readProgress: async () => {
        reads += 1;
        if (fails) throw new Error('no answer');
        return { running: true, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }] };
      },
    });
    await settle(60);
    fails = true;
    await settle(400);
    expect(view?.container.querySelector('[data-install-blind]')?.textContent).toContain(
      'Could not see how the install is going.',
    );
    expect(acts.at(-1)).toBe('cleared');
    fails = false;
    const before = reads;
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-blind-retry]'), 'Try again').click(),
    );
    await settle(30);
    expect(reads).toBeGreaterThan(before);
    expect(installs).toBe(0);
    expect(view?.container.querySelector('[data-install-blind]')).toBeNull();
  });

  const FOURTH: Harness = { key: 'fourth', label: 'Fourth', install: { found: false, reason: 'not here' } };
  const THREE = [CLAUDE, CODEX_MISSING, FOURTH];
  const THREE_HOSTS = hostToolsOf({
    codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
    fourth: { stage: 'not-installed', install: { kind: 'runnable', command: 'install fourth' } },
  } as never);
  const item = (harness: string, stage: 'installing' | 'waiting' | 'done') => ({
    harness,
    how: `Install ${harness}.`,
    stage,
  });

  it('slow found install: Next goes on and installs nothing; a ticked tool that is neither here nor running is remembered for the closing page (blocker 1)', async () => {
    let installs = 0;
    let other = false;
    const fake = await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async () => {
        installs += 1;
      },
      slowMs: 200,
      readProgress: async () => ({ running: other, items: other ? [item('fourth', 'installing')] : [] }),
    });
    await settle(60);
    // Ticked first: while an install runs the choices are locked, so a later tick is not possible.
    await interact(() => box('codex').click());
    other = true;
    await settle(150);
    expect(acts.at(-1)).toBe('next-off');
    await settle(400);
    expect(acts.at(-1)).toBe('cleared');
    await interact(async () => {
      await press();
    });
    expect(installs).toBe(0);
    expect(fake.memory.stillInstalling).toBe('fourth');
    expect(fake.memory.notInstalled).toBe('codex');
  });

  it('a tool that joins the running install later (the second half of a mixed request) is ticked at THAT read (blocker 2)', async () => {
    let second = false;
    const { memory } = await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      readProgress: async () => ({
        running: true,
        items: second ? [item('fourth', 'done'), item('codex', 'waiting')] : [item('fourth', 'installing')],
      }),
    });
    await settle(60);
    // CHANGED ROW: the list is gone while an install runs, so what is ticked is read from the run's memory.
    expect(String(memory.agentsOn).split(',')).toContain('fourth');
    expect(String(memory.agentsOn).split(',')).not.toContain('codex');
    second = true;
    await settle(60);
    expect(String(memory.agentsOn).split(',')).toContain('codex');
  });

  it('Retry that fails for another reason shows the NEW words, and a failed install shows its card even when no progress can be read (blocker 4a, 4c)', async () => {
    const words = [
      'Codex could not be installed: the disk is full.',
      'Codex could not be installed: the download stopped.',
    ];
    let at = 0;
    await mountPage({
      install: async () => {
        throw new InstallFailure([{ harness: 'codex', sentence: words[at++] ?? '' }]);
      },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    expect(view?.container.querySelector('[data-install-failed]')?.textContent).toBe(words[0]);
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-retry="codex"]'), 'Retry').click(),
    );
    await settle(30);
    expect(view?.container.querySelector('[data-install-failed]')?.textContent).toBe(words[1]);
  });

  it('CHANGED ROW (was: Next is the page’s own at once): an own install that fails keeps Next off until the failed row is answered, and "Go on without" lights it (blocker 5)', async () => {
    let running = false;
    await mountPage({
      install: async () => {
        running = true;
        await new Promise(resolve => setTimeout(resolve, 100));
        running = false;
        throw new InstallFailure([{ harness: 'codex', sentence: 'Codex could not be installed: disk full.' }]);
      },
      readProgress: async () => ({
        running,
        items: [{ ...item('codex', 'installing'), stage: running ? 'installing' : 'failed', sentence: 'disk full' }],
      }),
    });
    await interact(() => box('codex').click());
    void held.save?.().catch(() => undefined);
    await settle(400);
    // The failed row stands with its reason and its two buttons; Next is not lit until it is answered (it was lit at once before).
    expect(view?.container.querySelector('[data-install-failed]')).not.toBeNull();
    expect(acts.at(-1)).toBe('next-off');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-go-on="codex"]'), 'Go on without').click(),
    );
    await settle(60);
    expect(acts.at(-1)).toBe('cleared');
  });

  it('an arrival read that fails is asked again, not once for ever', async () => {
    let calls = 0;
    await mountPage({
      readProgress: async () => {
        calls += 1;
        if (calls <= 2) throw new Error('not yet');
        return { running: true, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }] };
      },
    });
    await settle(400);
    expect(view?.container.querySelector('[data-install-item="codex"]')).not.toBeNull();
    expect(acts).toContain('next-off');
  });

  it('a second install refused as already running (409) is shown like the found one, its tool ticked, and not said again above Next', async () => {
    let running = false;
    const { memory } = await mountPage({
      install: async () => {
        running = true;
        throw Object.assign(new Error('an install is already running on this machine; wait for it to finish'), {
          status: 409,
          code: 'fleet_setup_busy',
        });
      },
      readProgress: async () =>
        running
          ? { running: true, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }] }
          : { running: false, items: [] },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await expect(held.save?.()).rejects.toBeInstanceOf(SaidOnPage);
    });
    await settle(60);
    expect(view?.container.querySelector('[data-install-item="codex"]')).not.toBeNull();
    expect(String(memory.agentsOn).split(',')).toContain('codex');
    expect(acts.at(-1)).toBe('next-off');
  });

  it('a tool whose install is found running is ticked (what was asked for on the other visit or device stays asked for), and stays ticked when it ends', async () => {
    let finished = false;
    const { memory } = await mountPage({
      list: async () =>
        finished ? [CLAUDE, { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } }] : INSTALLED,
      readProgress: async () =>
        finished
          ? { running: false, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'done' }] }
          : { running: true, items: [{ harness: 'codex', how: 'Download Codex.', stage: 'installing' }] },
    });
    await settle(60);
    expect(String(memory.agentsOn).split(',')).toContain('codex');
    finished = true;
    await settle(120);
    expect(box('codex').checked).toBe(true);
  });

  it('a daemon that restarted (nothing running, nothing listed) leaves the page as it was: no lock', async () => {
    await mountPage({ readProgress: async () => ({ running: false, items: [] }) });
    await settle(60);
    expect(acts).not.toContain('next-off');
    expect(view?.container.querySelector('[data-install-item]')).toBeNull();
  });

  it('installs nothing when only installed tools are ticked (no commit is held at all)', async () => {
    const { calls } = await mountPage({ install: async () => undefined });
    expect(calls).toEqual(['ready']);
    expect(held.save).toBeNull();
  });

  it('never installs a tool that is not ticked, one with no install step, or one already installed', async () => {
    const seen: string[] = [];
    const { calls } = await mountPage({
      list: async () => [
        CLAUDE,
        CODEX_MISSING,
        { key: 'antigravity', label: 'Antigravity', install: { found: false, reason: 'install it yourself' } },
      ],
      install: async targets => {
        seen.push(...targets.map(target => target.harness.key));
      },
    });
    // Codex is installable but not ticked; Antigravity has no plan; Claude Code is installed.
    expect(calls).toEqual(['ready']);
    expect(held.save).toBeNull();
    expect(box('antigravity').disabled).toBe(true);
    expect(seen).toEqual([]);
  });

  it('un-ticking the installable tool gives Next back its plain save', async () => {
    const { calls } = await mountPage({ install: async () => undefined });
    await interact(() => box('codex').click());
    await interact(() => box('codex').click());
    expect(calls).toEqual(['ready', 'commit:hold', 'commit:clear']);
  });
});

describe('Other models', () => {
  it('is one quiet row; opening it lists the catalog providers, and a ticked provider asks which harness runs it', async () => {
    const { memory } = await mountPage();
    expect(view?.container.querySelector('[data-agent-providers]')).toBeNull();
    await interact(() =>
      must(view?.container.querySelector<HTMLButtonElement>('.fy-cl__more'), 'Other models').click(),
    );
    const list = must(view?.container.querySelector('[data-agent-providers]'), 'the providers');
    expect([...list.querySelectorAll('[data-choice]')].map(row => row.getAttribute('data-choice'))).toEqual([
      'alpha-ai',
      'beta-ai',
    ]);
    expect(list.querySelector('[data-agent-harness]')).toBeNull();
    await interact(() => must(list.querySelector<HTMLInputElement>('[data-choice="beta-ai"] input'), 'beta').click());
    const harness = must(list.querySelector('[data-agent-harness="beta-ai"]'), 'the harness choice');
    expect([...harness.querySelectorAll('input')].map(input => input.value)).toEqual(['claude-code', 'codex']);
    await interact(() => must(harness.querySelectorAll<HTMLInputElement>('input')[1], 'codex').click());
    expect(memory).toMatchObject({ agentsOn: 'claude-code,codex', agentsOff: '' });
  });

  it('a catalog that cannot be read says so and offers to try again', async () => {
    let attempts = 0;
    await mountPage({
      read: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('down');
        return PROVIDERS;
      },
    });
    await interact(() =>
      must(view?.container.querySelector<HTMLButtonElement>('.fy-cl__more'), 'Other models').click(),
    );
    expect(view?.container.querySelector('[data-agent-providers-failed]')).not.toBeNull();
    await interact(() =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-agent-providers-failed] button'), 'retry').click(),
    );
    expect(view?.container.querySelector('[data-agent-providers-failed]')).toBeNull();
    expect(attempts).toBe(2);
  });
});

describe('an empty pick', () => {
  it('holds Next with a clear message and says so; a pick lets it through again', async () => {
    const { calls } = await mountPage();
    await interact(() => box('claude-code').click());
    expect(calls).toEqual(['ready', 'commit:hold']);
    expect(view?.container.querySelector('[data-agent-none]')?.textContent).toContain('at least one');
    await expect(held.save?.()).rejects.toThrow('at least one');
    await interact(() => box('claude-code').click());
    expect(calls).toEqual(['ready', 'commit:hold', 'commit:clear']);
    expect(view?.container.querySelector('[data-agent-none]')).toBeNull();
  });

  it('with nothing on this computer says to tick one and we install it, not a dead end', async () => {
    const { calls } = await mountPage({ list: async () => [CODEX_MISSING] });
    expect(calls).toEqual(['ready', 'commit:hold']);
    expect(view?.container.querySelector('[data-agent-none]')?.textContent).toContain('we install it');
    await expect(held.save?.()).rejects.toThrow('we install it');
  });

  it('a machine whose registry lists no harness says there is nothing to set up, rather than asking for a pick', async () => {
    const { calls } = await mountPage({ list: async () => [] });
    expect(calls).toEqual(['ready', 'commit:hold']);
    const note = view?.container.querySelector('[data-agent-none]')?.textContent ?? '';
    expect(note).toContain('No AI tool is installed');
    expect(note).not.toContain('Pick at least one');
    await expect(held.save?.()).rejects.toThrow('No AI tool is installed');
  });
});

describe("the list is the registry's, not the page's", () => {
  it('lists a third harness, after the ones the tool order names, and ticks it only when it is installed', async () => {
    const { memory } = await mountPage({
      list: async () => [
        { key: 'fake-third', label: 'Fake Third', install: { found: false, reason: 'not here' } },
        CODEX_MISSING,
        CLAUDE,
      ],
    });
    expect(rows()).toEqual(['claude-code', 'codex', 'fake-third']);
    expect(box('fake-third').checked).toBe(false);
    expect(memory).toMatchObject({ agentsOn: 'claude-code', agentsOff: 'codex,fake-third' });
  });

  it('draws nothing to pick until the registry is known, then says it is ready', async () => {
    const fake = fakeStep();
    let release: (list: readonly Harness[]) => void = () => undefined;
    view = await mount(
      <AgentsPage
        step={fake.step}
        readHarnesses={() => new Promise<readonly Harness[]>(resolve => (release = resolve))}
        readProviders={async () => PROVIDERS}
      />,
    );
    expect(view?.container.querySelector('[data-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-agent-harnesses-reading]')).not.toBeNull();
    expect(fake.calls).toEqual([]);
    await interact(() => release(INSTALLED));
    expect(view?.container.querySelector('[data-choice="claude-code"]')).not.toBeNull();
    expect(fake.calls).toEqual(['ready']);
  });

  it('says so and offers to try again when the registry cannot be read', async () => {
    const fake = fakeStep();
    let attempts = 0;
    view = await mount(
      <AgentsPage
        step={fake.step}
        readHarnesses={async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('down');
          return INSTALLED;
        }}
        readProviders={async () => PROVIDERS}
      />,
    );
    expect(view?.container.querySelector('[data-agent-harnesses-failed]')).not.toBeNull();
    await interact(() =>
      must(view?.container.querySelector<HTMLButtonElement>('[data-agent-harnesses-failed] button'), 'retry').click(),
    );
    expect(view?.container.querySelector('[data-choice="claude-code"]')).not.toBeNull();
    expect(attempts).toBe(2);
  });
});

describe('the built-in Ferretry row', () => {
  const FERRETRY: readonly Harness[] = [
    { key: 'ferretry-free', label: 'Ferretry (free)', install: { found: true, version: '5.0.0' } },
    { key: 'ferretry-strict', label: 'Ferretry (strict)', install: { found: true, version: '5.0.0' } },
  ];
  const NONE_FOUND: readonly Harness[] = [
    {
      key: 'claude-code',
      label: 'Claude Code',
      install: { found: false, reason: 'Claude Code is not on this computer' },
    },
    CODEX_MISSING,
    ...FERRETRY,
  ];

  it('shows TWO rows, Free and Strict, each saying how it differs and that nothing is to be installed', async () => {
    await mountPage({ list: async () => [...INSTALLED, ...FERRETRY] });
    expect(rows().filter(name => name?.startsWith('ferretry'))).toEqual(['ferretry-free', 'ferretry-strict']);
    expect(rowText('ferretry-free')).toContain('Short instructions and one tool, the terminal.');
    expect(rowText('ferretry-strict')).toContain('Full instructions and a fixed set of tools.');
    for (const key of ['ferretry-free', 'ferretry-strict'])
      expect(rowText(key).toLowerCase()).toContain('nothing to install');
  });

  it('ticks and unticks each on its own', async () => {
    const { memory } = await mountPage({ list: async () => NONE_FOUND });
    expect(box('ferretry-free').checked).toBe(true);
    expect(box('ferretry-strict').checked).toBe(true);
    await interact(() => box('ferretry-free').click());
    expect(box('ferretry-free').checked).toBe(false);
    expect(box('ferretry-strict').checked).toBe(true);
    expect(memory).toMatchObject({ agentsOn: 'ferretry-strict' });
  });

  it('is ticked when neither Claude Code nor Codex is found, and walks both Ferretry keys', async () => {
    const { memory } = await mountPage({ list: async () => NONE_FOUND });
    expect(box('ferretry-free').checked).toBe(true);
    expect(box('ferretry-strict').checked).toBe(true);
    expect(memory).toMatchObject({ agentsOn: 'ferretry-free,ferretry-strict', agentsOff: 'claude-code,codex' });
  });

  it('is not ticked when one of them is found', async () => {
    const { memory } = await mountPage({ list: async () => [...INSTALLED, ...FERRETRY] });
    expect(box('ferretry-free').checked).toBe(false);
    expect(box('ferretry-strict').checked).toBe(false);
    expect(box('claude-code').checked).toBe(true);
    expect(memory).toMatchObject({ agentsOn: 'claude-code' });
  });

  it('installs nothing when it is ticked and Next is pressed', async () => {
    const installs: (readonly InstallTarget[])[] = [];
    await mountPage({
      list: async () => NONE_FOUND,
      install: async targets => void installs.push(targets),
    });
    expect(box('ferretry-free').checked).toBe(true);
    await press();
    expect(installs).toEqual([]);
    expect(pageText()).not.toContain('Installing…');
  });

  it('unticking it, with nothing else ticked, holds Next like any empty pick', async () => {
    await mountPage({ list: async () => NONE_FOUND });
    await interact(() => box('ferretry-free').click());
    await interact(() => box('ferretry-strict').click());
    expect(box('ferretry-free').checked).toBe(false);
    expect(box('ferretry-strict').checked).toBe(false);
    await expect(held.save?.()).rejects.toThrow();
  });

  describe('while the harness has not been built (found: false)', () => {
    const STUB: readonly Harness[] = [
      {
        key: 'ferretry-free',
        label: 'Ferretry (free)',
        install: { found: false, reason: 'The Ferretry harness is not built yet.' },
      },
      {
        key: 'ferretry-strict',
        label: 'Ferretry (strict)',
        install: { found: false, reason: 'The Ferretry harness is not built yet.' },
      },
    ];
    const FRESH: readonly Harness[] = [
      {
        key: 'claude-code',
        label: 'Claude Code',
        install: { found: false, reason: 'Claude Code is not on this computer' },
      },
      CODEX_MISSING,
      ...STUB,
    ];

    it('lists both rows, cannot tick them and says why, and ticks nothing on a fresh machine', async () => {
      const { memory } = await mountPage({ list: async () => FRESH });
      expect(rows().filter(name => name?.startsWith('ferretry'))).toEqual(['ferretry-free', 'ferretry-strict']);
      expect(box('ferretry-free').disabled).toBe(true);
      expect(rowText('ferretry-free')).toContain('The Ferretry harness is not built yet.');
      expect(box('claude-code').checked).toBe(false);
      expect(memory).not.toMatchObject({ agentsOn: expect.stringContaining('ferretry') });
    });

    it('holds Next exactly as before: nothing ticked, with the words that say to tick one', async () => {
      await mountPage({ list: async () => FRESH });
      expect(pageText()).toContain('Tick one below and we install it');
      await expect(held.save?.()).rejects.toThrow();
    });

    it('says the same beside an installed tool', async () => {
      await mountPage({ list: async () => [...INSTALLED, ...STUB] });
      expect(box('ferretry-strict').disabled).toBe(true);
      expect(box('claude-code').checked).toBe(true);
    });
  });
});

describe('a tool the page knows nothing about yet is never passed over in silence', () => {
  const CHECKING: Harness = { key: 'codex', label: 'Codex' };
  const COULD_NOT: Harness = {
    key: 'codex',
    label: 'Codex',
    install: { found: false, reason: 'Codex could not be checked' },
  };

  it('ticked while Checking, the fact comes after 3 s: Next looks (with words), then installs it', async () => {
    let arrived = false;
    const installs: (readonly InstallTarget[])[] = [];
    await mountPage({
      list: async () => [CLAUDE, arrived ? CODEX_MISSING : CHECKING],
      recheckMs: 600_000,
      install: async targets => void installs.push(targets),
    });
    await interact(() => box('codex').click());
    expect(box('codex').checked).toBe(true);
    // The save starts the install and stays on the page (a SaidOnPage): that is its ending here.
    const saving = held.save?.()?.catch((error: unknown) => {
      if (!(error instanceof SaidOnPage)) throw error;
    });
    expect(saving).toBeDefined();
    // Renders flush when each settle ends, so the look is moved on in several short steps.
    for (let step = 0; step < 4; step += 1) await settle(500);
    expect(pageText()).toContain('Looking at whether Codex is on this computer…');
    expect(installs).toEqual([]);
    arrived = true;
    for (let step = 0; step < 6; step += 1) await settle(500);
    await saving;
    expect(installs.map(run => run.map(target => target.harness.key))).toEqual([['codex']]);
    expect(pageText()).not.toContain('Looking at whether');
  });

  it('still unknown after the look: Next says so by name, and the second press goes on', async () => {
    const installs: (readonly InstallTarget[])[] = [];
    await mountPage({
      list: async () => [CLAUDE, CHECKING],
      recheckMs: 600_000,
      lookMs: 800,
      install: async targets => void installs.push(targets),
    });
    await interact(() => box('codex').click());
    const first = held.save?.();
    const said = first?.catch((error: Error) => error.message);
    await settle(2500);
    expect(await said).toContain('Could not check whether Codex is on this computer');
    const second = held.save?.();
    await settle(2500);
    await second;
    expect(installs).toEqual([]);
  });

  it('could not be checked, then found missing: the row can be ticked without a reload', async () => {
    let looked = false;
    await mountPage({
      list: async () => [CLAUDE, looked ? CODEX_MISSING : COULD_NOT],
      recheckMs: 500,
    });
    expect(rowText('codex')).toContain('Checking…');
    looked = true;
    await settle(2000);
    expect(rowText('codex')).not.toContain('Checking…');
    expect(rowText('codex')).toContain('Installs with install codex');
    expect(box('codex').disabled).toBe(false);
    await interact(() => box('codex').click());
    expect(box('codex').checked).toBe(true);
  });

  it('the status line never says a tool signs in next while it is not known to be here', async () => {
    await mountPage({
      list: async () => [CLAUDE, CHECKING],
      recheckMs: 600_000,
      hosts: hostToolsOf({ codex: { stage: 'needs-sign-in', install: null } } as never),
    });
    await interact(() => box('codex').click());
    const line = view?.container.querySelector('[data-agent-status]')?.textContent ?? '';
    expect(line).toContain('2 selected');
    expect(line).not.toContain('signs in next');
  });

  it('is held by one registration while the pick changes: a press is never between two', async () => {
    const { calls } = await mountPage({ list: async () => [CLAUDE, CHECKING], recheckMs: 600_000 });
    await interact(() => box('codex').click());
    const before = calls.filter(call => call === 'commit:hold').length;
    // The pick changes twice (Claude Code off, on) and Next stays held by the same one registration.
    await interact(() => box('claude-code').click());
    await interact(() => box('claude-code').click());
    expect(calls.filter(call => call === 'commit:hold').length).toBe(before);
    expect(held.save).not.toBeNull();
  });

  it('keeps asking, every few seconds, as long as a row has no fact', async () => {
    let asked = 0;
    await mountPage({
      list: async () => {
        asked += 1;
        return [CLAUDE, CHECKING];
      },
      recheckMs: 500,
    });
    await settle(500 + 1500 * 3);
    expect(asked).toBeGreaterThanOrEqual(4);
  });
});

describe('the installing page', () => {
  const FOURTH: Harness = { key: 'fourth', label: 'Fourth', install: { found: false, reason: 'not here' } };
  const THREE = [CLAUDE, CODEX_MISSING, FOURTH];
  const THREE_HOSTS = hostToolsOf({
    codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
    fourth: { stage: 'not-installed', install: { kind: 'runnable', command: 'install fourth' } },
  } as never);
  const step = (harness: string, stage: 'waiting' | 'installing' | 'checking' | 'done' | 'failed', extra = {}) => ({
    harness,
    how: `Install ${harness}.`,
    stage,
    ...extra,
  });
  const words = (): string =>
    said
      .filter(entry => entry !== null)
      .map(entry => `${entry?.title}|${entry?.line}`)
      .at(-1) ?? '';

  it('after Next the list is GONE and the page says Installing your coding agents with one row per tool, by its label', async () => {
    let started = false;
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: () => {
        started = true;
        return new Promise<void>(() => undefined);
      },
      readProgress: async () => ({
        running: started,
        items: started ? [step('codex', 'installing'), step('fourth', 'waiting')] : [],
      }),
    });
    await interact(() => box('codex').click());
    await interact(() => box('fourth').click());
    expect(view?.container.querySelector('[data-installing-view]')).toBeNull();
    await interact(async () => {
      await press();
    });
    await settle(80);
    expect(view?.container.querySelector('[data-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-installing-view]')).not.toBeNull();
    expect([...(view?.container.querySelectorAll('[data-install-item]') ?? [])].map(item => item.textContent)).toEqual([
      'CodexInstalling',
      'FourthWaiting',
    ]);
    expect(words()).toBe('Installing your coding agents|This can take a few minutes. You do not have to do anything.');
    // Next is one word everywhere, and not lit while anything runs.
    expect(acts.at(-1)).toBe('next-off');
  });

  it('a reload in the middle comes back to THIS page (the progress read carries it), and a second device sees the same', async () => {
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      readProgress: async () => ({ running: true, items: [step('codex', 'installing'), step('fourth', 'waiting')] }),
    });
    await settle(80);
    expect(view?.container.querySelector('[data-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-install-item="codex"]')?.getAttribute('data-install-stage')).toBe(
      'installing',
    );
    expect(words()).toContain('Installing your coding agents');
    expect(acts.at(-1)).toBe('next-off');
  });

  it('Back and coming back stops nothing: the page is drawn again from the progress, and no second install starts', async () => {
    let installs = 0;
    const progress = async () => ({ running: true, items: [step('codex', 'installing')] });
    const options = {
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async () => {
        installs += 1;
      },
      readProgress: progress,
    };
    await mountPage(options);
    await settle(80);
    await view?.unmount();
    view = undefined;
    await mountPage(options);
    await settle(80);
    // (`view` is assigned inside mountPage: the compiler still reads it as the undefined of the line above)
    const again = view as unknown as { container: HTMLElement } | undefined;
    expect(again?.container.querySelector('[data-install-item="codex"]')?.getAttribute('data-install-stage')).toBe(
      'installing',
    );
    expect(installs).toBe(0);
  });

  it('one failed of three: the others run to their end, the failed row says why, Try again sends ONLY the failed one, and the title says so', async () => {
    const sentence = 'Fourth could not be installed: needs admin.';
    const sent: string[][] = [];
    let attempt = 0;
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async targets => {
        sent.push(targets.map(target => target.harness.key));
        attempt += 1;
        if (attempt === 1) throw new InstallFailure([{ harness: 'fourth', sentence }]);
      },
      readProgress: async () => ({
        running: false,
        items: [
          step('codex', 'done'),
          attempt === 1 ? step('fourth', 'failed', { sentence }) : step('fourth', 'installing'),
        ],
      }),
    });
    await interact(() => box('codex').click());
    await interact(() => box('fourth').click());
    await interact(async () => {
      await press();
    });
    await settle(80);
    expect(sent).toEqual([['codex', 'fourth']]);
    expect(view?.container.querySelector('[data-install-item="codex"]')?.getAttribute('data-install-stage')).toBe(
      'done',
    );
    expect(view?.container.querySelector('[data-install-failed]')?.textContent).toBe(sentence);
    expect(words()).toContain('One did not install');
    // a button that belongs to a line stands IN that line; the bottom button is Next, not lit until the failed row is answered
    expect(view?.container.querySelector('[data-install-item="fourth"] [data-install-retry="fourth"]')).not.toBeNull();
    expect(view?.container.querySelector('[data-install-item="codex"] [data-install-retry]')).toBeNull();
    expect(acts.at(-1)).toBe('next-off');
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-retry="fourth"]'), 'Try again').click(),
    );
    await settle(80);
    expect(sent).toEqual([['codex', 'fourth'], ['fourth']]);
  });

  it('all ready: the title says so, NO line stands under it (CHANGED ROW: it said "All ready."), and the page goes on by itself, once', async () => {
    let finished = false;
    const { calls } = await mountPage({
      list: async () =>
        finished ? [CLAUDE, { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } }] : [CLAUDE, CODEX_MISSING],
      readProgress: async () =>
        finished
          ? { running: false, items: [step('codex', 'done')] }
          : { running: true, items: [step('codex', 'installing')] },
    });
    await settle(80);
    expect(calls).not.toContain('next');
    finished = true;
    await settle(300);
    expect(words()).toBe('Codex is installed|');
    expect(calls.filter(call => call === 'next')).toEqual(['next']);
  });

  it('rests: with an install running or ended, the calls to say and act come to rest (no endless loop), and the progress is asked at its own pace', async () => {
    let reads = 0;
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      readProgress: async () => {
        reads += 1;
        return { running: true, items: [step('codex', 'installing'), step('fourth', 'waiting')] };
      },
    });
    await settle(100);
    const said1 = said.length;
    const acted1 = acts.length;
    // one render per settle (they run inside act): a few short ones let the page see the other install end, wait, and start again
    for (let round = 0; round < 8; round += 1) await settle(60);
    expect(said.length).toBe(said1);
    expect(acts.length).toBe(acted1);
    // 1.1 s at the page's 20 ms test pace is at most one read every 20 ms, never more
    expect(reads).toBeLessThanOrEqual(1_100 / 20 + 5);
  });

  it('a tool that waits behind somebody else’s install says Waiting, and one line says another install runs first', async () => {
    let busy = false;
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async () => {
        busy = true;
        throw Object.assign(new Error('an install is already running on this machine'), {
          status: 409,
          code: 'fleet_setup_busy',
        });
      },
      readProgress: async () =>
        busy ? { running: true, items: [step('fourth', 'installing')] } : { running: false, items: [] },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    }).catch(() => undefined);
    await settle(80);
    expect(view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe(
      'Waiting',
    );
    expect(view?.container.querySelector('[data-installing-other]')?.textContent).toBe('Another install runs first.');
  });
});

describe('the ways out of the installing page', () => {
  const FOURTH: Harness = { key: 'fourth', label: 'Fourth', install: { found: false, reason: 'not here' } };
  const THREE = [CLAUDE, CODEX_MISSING, FOURTH];
  const THREE_HOSTS = hostToolsOf({
    codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
    fourth: { stage: 'not-installed', install: { kind: 'runnable', command: 'install fourth' } },
  } as never);
  const step = (harness: string, stage: 'waiting' | 'installing' | 'checking' | 'done' | 'failed', extra = {}) => ({
    harness,
    how: `Install ${harness}.`,
    stage,
    ...extra,
  });
  const busy = (): Error =>
    Object.assign(new Error('an install is already running'), { code: 'fleet_setup_busy', status: 409 });

  it('the only agent picked fails and none is here: the second button is "Choose another", and it brings the list back with Next lit', async () => {
    const sentence = 'Codex could not be installed: the download is blocked.';
    const { calls } = await mountPage({
      list: async () => [{ ...CLAUDE, install: { found: false, reason: 'not here' } }, CODEX_MISSING],
      hosts: hostToolsOf({
        codex: { stage: 'not-installed', install: { kind: 'runnable', command: 'install codex' } },
      } as never),
      install: async () => {
        throw new InstallFailure([{ harness: 'codex', sentence }]);
      },
      readProgress: async () => ({ running: false, items: [step('codex', 'failed', { sentence })] }),
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(80);
    const second = view?.container.querySelector('[data-install-item="codex"] [data-install-go-on="codex"]');
    expect(second?.textContent).toBe('Choose another');
    expect(acts.at(-1)).toBe('next-off');
    await interact(() => (second as HTMLElement).click());
    await settle(80);
    expect(view?.container.querySelector('[data-installing-view]')).toBeNull();
    expect(view?.container.querySelector('[data-choice]')).not.toBeNull();
    expect(calls).not.toContain('next');
    expect(acts.at(-1)).not.toBe('next-off');
    // Ticking the same failed tool again does not bring the failed page back: only the press on Next does.
    await interact(() => box('codex').click());
    await settle(80);
    expect(view?.container.querySelector('[data-installing-view]')).toBeNull();
    expect(view?.container.querySelector('[data-install-item="codex"]')).toBeNull();
    expect(calls).not.toContain('next');
  });

  it('after a good install the installing page stays until the next read is in: the list never comes back for a moment, and the page then goes on', async () => {
    let installed = false;
    let release: () => void = () => undefined;
    let held: Promise<void> | null = null;
    const { calls } = await mountPage({
      list: async () =>
        installed ? [CLAUDE, { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } }] : INSTALLED,
      install: async () => {
        installed = true;
        // The read of the machine that follows the answer is held until the test lets it go.
        held = new Promise<void>(resolve => {
          release = resolve;
        });
      },
      readProgress: async () => {
        if (held !== null) await held;
        return { running: false, items: [] };
      },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(60);
    // The answer is in, the next read is not: the installing page, not the list, and the page has not gone on yet.
    expect(view?.container.querySelector('[data-choice]')).toBeNull();
    expect(view?.container.querySelector('[data-installing-view]')).not.toBeNull();
    expect(calls).not.toContain('next');
    release();
    await settle(60);
    expect(calls.filter(call => call === 'next')).toEqual(['next']);
  });

  it('"Go on without" as the last open answer goes on at once when the rest is ready', async () => {
    const sentence = 'Fourth could not be installed: needs admin.';
    const { calls } = await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async () => {
        throw new InstallFailure([{ harness: 'fourth', sentence }]);
      },
      readProgress: async () => ({
        running: false,
        items: [step('codex', 'done'), step('fourth', 'failed', { sentence })],
      }),
    });
    await interact(() => box('fourth').click());
    await interact(async () => {
      await press();
    });
    await settle(80);
    const leave = view?.container.querySelector('[data-install-go-on="fourth"]');
    expect(leave?.textContent).toBe('Go on without Fourth');
    expect(calls).not.toContain('next');
    await interact(() => (leave as HTMLElement).click());
    await settle(60);
    expect(calls.filter(call => call === 'next')).toEqual(['next']);
  });

  it('two tools failed, one is left out, the other is tried again: while the answer is in and the next read is not, only the retried tool shows as done', async () => {
    const codexSentence = 'Codex could not be installed: needs admin.';
    const fourthSentence = 'Fourth could not be installed: needs admin.';
    let tries = 0;
    let release: () => void = () => undefined;
    let held: Promise<void> | null = null;
    await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      install: async () => {
        tries += 1;
        if (tries === 1)
          throw new InstallFailure([
            { harness: 'codex', sentence: codexSentence },
            { harness: 'fourth', sentence: fourthSentence },
          ]);
        // The second answer is good; the read of the machine that follows it is held until the test lets it go.
        held = new Promise<void>(resolve => {
          release = resolve;
        });
      },
      readProgress: async () => {
        if (held !== null) await held;
        return {
          running: false,
          items:
            tries === 0 || held !== null
              ? []
              : [
                  step('codex', 'failed', { sentence: codexSentence }),
                  step('fourth', 'failed', { sentence: fourthSentence }),
                ],
        };
      },
    });
    await interact(() => box('codex').click());
    await interact(() => box('fourth').click());
    await interact(async () => {
      await press();
    });
    await settle(80);
    // Fourth is left out: Codex is still open, so the page does not go on.
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-go-on="fourth"]'), 'Go on without Fourth').click(),
    );
    await settle(60);
    // Codex is tried again and installs.
    await interact(() =>
      must(view?.container.querySelector<HTMLElement>('[data-install-retry="codex"]'), 'Retry').click(),
    );
    await settle(60);
    expect(tries).toBe(2);
    // What a person sees now: Codex is done; Fourth, which was left out, is not drawn at all (not as done).
    expect(view?.container.querySelector('[data-install-item="codex"]')?.getAttribute('data-install-stage')).toBe(
      'done',
    );
    expect(view?.container.querySelector('[data-install-item="fourth"]')).toBeNull();
    release();
    await settle(60);
  });

  it("a failure of SOMEBODY ELSE's install that this page only saw: Go on without (or Choose another) takes it away too, and it does not come back", async () => {
    let failed = false;
    const sentence = 'Fourth could not be installed: needs admin.';
    const { calls, memory } = await mountPage({
      list: async () => THREE,
      hosts: THREE_HOSTS,
      readProgress: async () =>
        failed
          ? { running: false, items: [step('fourth', 'failed', { sentence })] }
          : { running: true, items: [step('fourth', 'installing')] },
    });
    await settle(60);
    failed = true;
    await settle(60);
    await settle(60);
    expect(view?.container.querySelector('[data-install-item="fourth"][data-install-stage="failed"]')).not.toBeNull();
    const leave = view?.container.querySelector('[data-install-go-on="fourth"]');
    expect(leave?.textContent).toBe('Go on without Fourth');
    await interact(() => (leave as HTMLElement).click());
    await settle(60);
    await settle(60);
    expect(String(memory.agentsOn).split(',')).not.toContain('fourth');
    expect(calls.filter(call => call === 'next')).toEqual(['next']);
    expect(view?.container.querySelector('[data-install-item="fourth"]')).toBeNull();
  });

  it('the same with no other agent here: Choose another takes the seen failure away and the list comes back', async () => {
    let failed = false;
    const sentence = 'Fourth could not be installed: needs admin.';
    const { calls, memory } = await mountPage({
      list: async () => [{ ...CLAUDE, install: { found: false, reason: 'not here' } }, CODEX_MISSING, FOURTH],
      hosts: THREE_HOSTS,
      readProgress: async () =>
        failed
          ? { running: false, items: [step('fourth', 'failed', { sentence })] }
          : { running: true, items: [step('fourth', 'installing')] },
    });
    await settle(60);
    failed = true;
    await settle(60);
    await settle(60);
    const leave = view?.container.querySelector('[data-install-go-on="fourth"]');
    expect(leave?.textContent).toBe('Choose another');
    await interact(() => (leave as HTMLElement).click());
    await settle(60);
    await settle(60);
    expect(String(memory.agentsOn).split(',')).not.toContain('fourth');
    expect(calls).not.toContain('next');
    expect(view?.container.querySelector('[data-installing-view]')).toBeNull();
    expect(view?.container.querySelector('[data-choice]')).not.toBeNull();
  });

  it('refused because somebody else installs: when that one has ended the page starts the asked tool itself, once, and is ready only when it is here', async () => {
    let other = false;
    let codexHere = false;
    const sent: string[][] = [];
    const { calls } = await mountPage({
      list: async () => [
        CLAUDE,
        codexHere ? { ...CODEX_MISSING, install: { found: true, version: '1.0.0' } } : CODEX_MISSING,
      ],
      install: async targets => {
        sent.push(targets.map(target => target.harness.key));
        if (sent.length === 1) {
          other = true;
          throw busy();
        }
        codexHere = true;
      },
      readProgress: async () =>
        other
          ? { running: true, items: [step('fourth', 'installing')] }
          : { running: false, items: [step('fourth', 'done'), ...(codexHere ? [step('codex', 'done')] : [])] },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(120);
    expect(sent).toEqual([['codex']]);
    expect(view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe(
      'Waiting',
    );
    expect(calls).not.toContain('next');
    other = false;
    // one render per settle (they run inside act): a few short ones let the page see the other install end, wait, and start again
    for (let round = 0; round < 8; round += 1) await settle(60);
    expect(sent).toEqual([['codex'], ['codex']]);
    expect(calls.filter(call => call === 'next')).toEqual(['next']);
  });

  it('refused again: the page waits again, and never goes on while the asked tool is not here', async () => {
    let other = false;
    const sent: string[][] = [];
    const { calls } = await mountPage({
      install: async targets => {
        sent.push(targets.map(target => target.harness.key));
        other = true;
        throw busy();
      },
      readProgress: async () =>
        other
          ? { running: true, items: [step('fourth', 'installing')] }
          : { running: false, items: [step('fourth', 'done')] },
    });
    await interact(() => box('codex').click());
    await interact(async () => {
      await press();
    });
    await settle(100);
    other = false;
    // one render per settle (they run inside act): a few short ones let the page see the other install end, wait, and start again
    for (let round = 0; round < 8; round += 1) await settle(60);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(calls).not.toContain('next');
    expect(view?.container.querySelector('[data-install-item="codex"] [data-installing-word]')?.textContent).toBe(
      'Waiting',
    );
  });
});
