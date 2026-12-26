/**
 * THE CARD OF A TOOL THAT IS NOT ON THIS MACHINE: "Not on this computer yet", the size where the plan names one, and ONE button that installs.
 * The plan is read when the card opens and the request carries the command it showed; progress comes from the daemon, so a reload finds a
 * running install; another install running is said and waited for; a failure says the daemon's reason and "Try again" installs again.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { InstallHarness, RETRY_MS, sizeOfPlan } from '../../../app/features/fleet/runtimes/install-harness.tsx';
import { forgetPageLines, installManualClock, type ManualClock } from '@ferretry/app/testing';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { type Call, scripted } from './features/fleet/account-support.ts';
import { scanOf } from './features/import-wizard/scans.ts';

const mounted: Mounted[] = [];
/** The card's timers are a manual clock here: `settle(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let clock: ManualClock | null = null;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  forgetPageLines();
  clock?.restore();
  clock = null;
  for (const view of mounted.splice(0)) await view.unmount();
});
const settle = (ms = 60): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      clock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });

const SCAN = 'GET /v1/runtimes/setup/scan' as const;
const INSTALL = 'POST /v1/runtimes/machine/tools/install' as const;
const PROGRESS = 'GET /v1/runtimes/machine/tools/install/progress' as const;

const base = scanOf({ claude: 'absent', codex: 'absent' });
const missing = (install: object) => ({
  ...base,
  tools: [{ harness: 'antigravity', label: 'Google Antigravity', installed: false, install }],
});
const here = { ...base, tools: [{ harness: 'antigravity', label: 'Google Antigravity', installed: true }] };
const RUNNABLE = {
  kind: 'runnable',
  command: 'download Antigravity 1.2.3 (about 120 MB, checked first)',
  pinned: true,
};
const IDLE = { running: false, items: [] };
const INSTALLED = {
  outcomes: [{ harness: 'antigravity', outcome: 'installed', command: RUNNABLE.command, output: [] }],
};

const card = async (
  routes: Parameters<typeof scripted>[0],
  props: {
    onInstalled?: (here: boolean) => void;
    onChecked?: (here: boolean | undefined) => void;
    quiet?: boolean;
  } = {},
) => {
  const calls: Call[] = [];
  const view = await mount(
    <InstallHarness
      client={scripted(routes, calls)}
      harness="antigravity"
      label="Google Antigravity"
      progressMs={20}
      onInstalled={props.onInstalled ?? (() => undefined)}
      {...(props.onChecked === undefined ? {} : { onChecked: props.onChecked })}
      {...(props.quiet === true ? { quiet: true } : {})}
    />,
  );
  mounted.push(view);
  await settle();
  return { view, calls };
};
const text = (view: Mounted): string => view.container.textContent ?? '';
const press = (view: Mounted, selector: string) =>
  interact(() => must(view.container.querySelector<HTMLButtonElement>(selector), selector).click());

describe('the install card', () => {
  it('names the tool as not here, the size the plan names, and ONE button; "Show what runs" holds the command', async () => {
    const { view } = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: IDLE });
    expect(text(view)).toContain('Not on this computer yet');
    expect(text(view)).toContain('Download: 120 MB');
    expect(view.container.querySelectorAll('button')).toHaveLength(1);
    expect(must(view.container.querySelector('[data-install-run]'), 'button').textContent).toBe(
      'Install Google Antigravity',
    );
    expect(view.container.querySelector('[data-install-command]')?.textContent).toBe(RUNNABLE.command);
  });

  it('one press installs, and the request carries the command the plan showed', async () => {
    const calls: Call[] = [];
    let installed = false;
    const view = await mount(
      <InstallHarness
        client={scripted(
          {
            [SCAN]: () => (installed ? here : missing(RUNNABLE)),
            [PROGRESS]: IDLE,
            [INSTALL]: () => {
              installed = true;
              return INSTALLED;
            },
          },
          calls,
        )}
        harness="antigravity"
        label="Google Antigravity"
        progressMs={20}
        onInstalled={() => undefined}
      />,
    );
    mounted.push(view);
    await settle();
    await press(view, '[data-install-run]');
    await settle();
    const sent = calls.find(call => call.route === INSTALL);
    expect(sent?.body).toEqual({
      harnesses: ['antigravity'],
      shown: [{ harness: 'antigravity', command: RUNNABLE.command }],
    });
    expect(calls.filter(call => call.route === INSTALL)).toHaveLength(1);
  });

  it('draws nothing for a tool that is here, and tells the caller so', async () => {
    const seen: (boolean | undefined)[] = [];
    const { view } = await card({ [SCAN]: here, [PROGRESS]: IDLE }, { onChecked: value => seen.push(value) });
    expect(text(view)).toBe('');
    expect(seen).toEqual([true]);
  });

  it('after a good install the caller is told the tool is here', async () => {
    let installed = false;
    const told: boolean[] = [];
    const { view } = await card(
      {
        [SCAN]: () => (installed ? here : missing(RUNNABLE)),
        [PROGRESS]: IDLE,
        [INSTALL]: () => {
          installed = true;
          return INSTALLED;
        },
      },
      { onInstalled: value => told.push(value) },
    );
    await press(view, '[data-install-run]');
    await settle();
    expect(told).toContain(true);
    expect(text(view)).toBe('');
  });

  it('a failure says the daemon’s reason, and Try again really installs again', async () => {
    let tries = 0;
    const failed = {
      outcomes: [
        {
          harness: 'antigravity',
          outcome: 'failed',
          cause: 'timed-out',
          reason: 'The download stopped half way.',
          manualCommand: 'get-agy',
          output: [],
        },
      ],
    };
    const { view, calls } = await card({
      [SCAN]: missing(RUNNABLE),
      [PROGRESS]: IDLE,
      [INSTALL]: () => {
        tries += 1;
        return failed;
      },
    });
    await press(view, '[data-install-run]');
    await settle();
    expect(text(view)).toContain('The download stopped half way.');
    const again = must(view.container.querySelector<HTMLButtonElement>('[data-install-run]'), 'Try again');
    expect(again.textContent).toBe('Try again');
    await interact(() => again.click());
    await settle();
    expect(tries).toBe(2);
    expect(calls.filter(call => call.route === INSTALL)).toHaveLength(2);
  });

  it('another install running is said, and this one goes on by itself when that has ended', async () => {
    let tries = 0;
    let busyUntil = 2;
    const other = { running: true, items: [{ harness: 'kiro', how: 'Downloads Kiro', stage: 'installing' }] };
    const { view } = await card({
      [SCAN]: missing(RUNNABLE),
      [PROGRESS]: () => (busyUntil > 0 ? other : IDLE),
      [INSTALL]: () => {
        tries += 1;
        if (busyUntil > 0)
          throw Object.assign(new Error('Another install is running.'), { status: 409, code: 'fleet_setup_busy' });
        return INSTALLED;
      },
    });
    await press(view, '[data-install-run]');
    await settle();
    expect(text(view)).toContain('Another install is running on this computer');
    expect(text(view)).toContain('goes on by itself when it has ended');
    expect(tries).toBe(1);
    busyUntil = 0;
    // The card's own tries are at least RETRY_MS apart: nothing is sent before that, and then it goes on by itself.
    await settle(RETRY_MS - 500);
    expect(tries).toBe(1);
    await settle(1500);
    expect(tries).toBe(2);
  });

  it('finds an install that is already running (a reload, a second device) and draws its steps', async () => {
    const running = {
      running: true,
      items: [{ harness: 'antigravity', how: 'Downloads Antigravity', stage: 'installing' }],
    };
    const { view } = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: running });
    expect(view.container.querySelector('[data-install-item="antigravity"]')).not.toBeNull();
    expect(view.container.querySelector('[data-install-run]')).toBeNull();
  });

  it('a tool with no plan says so plainly and how to get it, and offers no install', async () => {
    const { view } = await card({
      [SCAN]: missing({
        kind: 'no-package-manager',
        reason: 'There is no release of it for this machine.',
        manualCommand: 'see the vendor site',
      }),
      [PROGRESS]: IDLE,
    });
    expect(text(view)).toContain('There is no release of it for this machine. Run it yourself: see the vendor site');
    expect(view.container.querySelector('[data-install-run]')).toBeNull();
  });

  it('says so when the plan could not be read, and Try again reads it again', async () => {
    let reads = 0;
    const seen: (boolean | undefined)[] = [];
    const { view } = await card(
      {
        [SCAN]: () => {
          if (reads++ === 0) throw new Error('The machine did not answer.');
          return missing(RUNNABLE);
        },
        [PROGRESS]: IDLE,
      },
      { onChecked: value => seen.push(value) },
    );
    expect(seen).toEqual([undefined]);
    expect(text(view)).toContain('The machine did not answer');
    // A machine that could not be looked at is not a machine without the tool: nothing says "not on this computer".
    expect(text(view)).toContain('Could not look at this computer');
    expect(text(view)).not.toContain('Not on this computer yet');
    await press(view, '[data-install-look]');
    await settle();
    expect(view.container.querySelector('[data-install-run]')).not.toBeNull();
  });
});

const HARNESSES = ['antigravity', 'kiro', 'opencode', 'copilot', 'dsh', 'codex', 'claude-code'] as const;
const sevenMissing = {
  ...base,
  tools: HARNESSES.map(harness => ({ harness, label: harness, installed: false, install: RUNNABLE })),
};
const seven = async (routes: Parameters<typeof scripted>[0]) => {
  const calls: Call[] = [];
  const client = scripted(routes, calls);
  const view = await mount(
    <div>
      {HARNESSES.map(harness => (
        <InstallHarness
          key={harness}
          client={client}
          harness={harness}
          label={harness}
          progressMs={1000}
          onInstalled={() => undefined}
        />
      ))}
    </div>,
  );
  mounted.push(view);
  await settle();
  return { view, calls };
};
const count = (calls: Call[], route: string): number => calls.filter(call => call.route === route).length;

describe('seven cards on one page', () => {
  it('make ONE scan read, and idle for a minute cost a handful of progress reads (not seven every 1.5 s)', async () => {
    const { view, calls } = await seven({ [SCAN]: sevenMissing, [PROGRESS]: IDLE });
    expect(view.container.querySelectorAll('[data-install-run]')).toHaveLength(7);
    expect(count(calls, SCAN)).toBe(1);
    expect(count(calls, PROGRESS)).toBe(1);
    await settle(60_000);
    expect(count(calls, SCAN)).toBe(1);
    // Once on open, then one read every 15 s for the whole page: four more in the minute.
    expect(count(calls, PROGRESS)).toBeGreaterThanOrEqual(4);
    expect(count(calls, PROGRESS)).toBeLessThanOrEqual(6);
  });

  it('ask quickly only while something installs here, and slow down again when it has ended', async () => {
    let running = true;
    const going = { running: true, items: [{ harness: 'kiro', how: 'Downloads Kiro', stage: 'installing' }] };
    const { calls } = await seven({ [SCAN]: sevenMissing, [PROGRESS]: () => (running ? going : IDLE) });
    const before = count(calls, PROGRESS);
    await settle(10_000);
    // Ten seconds at the quick pace (1 s): about ten reads for all seven cards together.
    expect(count(calls, PROGRESS) - before).toBeGreaterThanOrEqual(8);
    expect(count(calls, PROGRESS) - before).toBeLessThanOrEqual(11);
    running = false;
    await settle(2_000);
    const slow = count(calls, PROGRESS);
    await settle(10_000);
    expect(count(calls, PROGRESS)).toBe(slow);
  });

  it('ask nothing at all while no card is missing its tool', async () => {
    const allHere = { ...base, tools: HARNESSES.map(harness => ({ harness, label: harness, installed: true })) };
    const { view, calls } = await seven({ [SCAN]: allHere, [PROGRESS]: IDLE });
    expect(view.container.textContent).toBe('');
    await settle(60_000);
    expect(count(calls, SCAN)).toBe(1);
    expect(count(calls, PROGRESS)).toBe(0);
  });

  it('ask nothing while the page is hidden, and read again when it shows', async () => {
    const hide = (state: 'hidden' | 'visible'): void => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const { calls } = await seven({ [SCAN]: sevenMissing, [PROGRESS]: IDLE });
    hide('hidden');
    const before = count(calls, PROGRESS);
    await settle(60_000);
    expect(count(calls, PROGRESS)).toBe(before);
    hide('visible');
    await settle();
    expect(count(calls, PROGRESS)).toBe(before + 1);
  });
});

describe('the installer is busy with something that is not an install', () => {
  it('the card tries again at most every five seconds, and says so', async () => {
    const busy = () => {
      throw Object.assign(new Error('Setup is busy.'), { status: 409, code: 'fleet_setup_busy' });
    };
    const { view, calls } = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: IDLE, [INSTALL]: busy });
    await press(view, '[data-install-run]');
    await settle(100);
    expect(text(view)).toContain('Something else is using the installer. Trying again in a few seconds');
    expect(count(calls, INSTALL)).toBe(1);
    await settle(RETRY_MS * 2);
    // One press, then one try every RETRY_MS: three requests in about eleven seconds, never a request per read.
    expect(count(calls, INSTALL)).toBeGreaterThanOrEqual(2);
    expect(count(calls, INSTALL)).toBeLessThanOrEqual(3);
  });
});

describe('an answer that was asked before the card’s own request ended', () => {
  const lateRunning = {
    running: true,
    items: [{ harness: 'antigravity', how: 'Downloads Antigravity', stage: 'installing' }],
  };
  /** A progress route whose reads can be held open while `hold` is set, and answered later in the order the test chooses. */
  const holdable = () => {
    const state = { hold: false, release: [] as ((answer: unknown) => void)[] };
    const route = () =>
      state.hold ? new Promise<unknown>(resolve => state.release.push(resolve)) : Promise.resolve(IDLE);
    return { state, route };
  };

  it('a read sent while the tool installed, answering after the failure, does not bring the install back or wipe the reason', async () => {
    const progress = holdable();
    let answerInstall: ((answer: unknown) => void) | undefined;
    const failed = {
      outcomes: [
        {
          harness: 'antigravity',
          outcome: 'failed',
          cause: 'timed-out',
          reason: 'The download stopped half way.',
          manualCommand: 'get-agy',
          output: [],
        },
      ],
    };
    const { view } = await card({
      [SCAN]: missing(RUNNABLE),
      [PROGRESS]: progress.route,
      [INSTALL]: () => new Promise<unknown>(resolve => (answerInstall = resolve)),
    });
    progress.state.hold = true;
    await press(view, '[data-install-run]');
    // A progress read goes out while the install runs, and is held open on the slow line.
    await settle(100);
    expect(progress.state.release.length).toBeGreaterThan(0);
    answerInstall?.(failed);
    await settle(50);
    // The older read answers now, saying the tool runs: the card was told otherwise by the request itself.
    progress.state.hold = false;
    for (const release of progress.state.release.splice(0)) release(lateRunning);
    await settle(200);
    expect(text(view)).toContain('The download stopped half way.');
    expect(view.container.querySelector('[data-install-item]')).toBeNull();
    await settle(3000);
    expect(text(view)).toContain('The download stopped half way.');
    expect(view.container.querySelector('[data-install-item]')).toBeNull();
  });

  it('the same with a busy answer: the late "running" read changes nothing, and the card still tries once per five seconds', async () => {
    const progress = holdable();
    let answerInstall: ((answer: unknown) => void) | undefined;
    let tries = 0;
    const { view } = await card({
      [SCAN]: missing(RUNNABLE),
      [PROGRESS]: progress.route,
      [INSTALL]: () => {
        tries += 1;
        if (tries === 1) return new Promise<unknown>(resolve => (answerInstall = resolve));
        throw Object.assign(new Error('Setup is busy.'), { status: 409, code: 'fleet_setup_busy' });
      },
    });
    progress.state.hold = true;
    await press(view, '[data-install-run]');
    await settle(100);
    expect(progress.state.release.length).toBeGreaterThan(0);
    answerInstall?.(
      Promise.reject(Object.assign(new Error('Setup is busy.'), { status: 409, code: 'fleet_setup_busy' })),
    );
    await settle(50);
    progress.state.hold = false;
    for (const release of progress.state.release.splice(0)) release(lateRunning);
    await settle(200);
    expect(view.container.querySelector('[data-install-item]')).toBeNull();
    expect(text(view)).toContain('Something else is using the installer');
    await settle(RETRY_MS * 2);
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(tries).toBeLessThanOrEqual(3);
  });
});

describe('between the end of a good install and the scan that says the tool is here', () => {
  it('never says "Not on this computer yet" again while that scan is out, and draws nothing once it has answered', async () => {
    let installed = false;
    let release: ((answer: unknown) => void) | undefined;
    const { view } = await card({
      // The scan after the install is held open: the answer of the machine is slow.
      [SCAN]: () => (installed ? new Promise<unknown>(resolve => (release = () => resolve(here))) : missing(RUNNABLE)),
      [PROGRESS]: IDLE,
      [INSTALL]: () => {
        installed = true;
        return INSTALLED;
      },
    });
    await press(view, '[data-install-run]');
    await settle(300);
    expect(release).toBeDefined();
    expect(text(view)).not.toContain('Not on this computer yet');
    expect(view.container.querySelector('[data-install-run]')).toBeNull();
    expect(text(view)).toContain('Looking at this computer');
    release?.(here);
    await settle(100);
    expect(text(view)).toBe('');
  });

  it('after a failure the reason comes at once, with no waiting line', async () => {
    const failed = {
      outcomes: [
        {
          harness: 'antigravity',
          outcome: 'failed',
          cause: 'failed',
          reason: 'The download did not match.',
          manualCommand: 'x',
          output: [],
        },
      ],
    };
    const { view } = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: IDLE, [INSTALL]: failed });
    await press(view, '[data-install-run]');
    await settle(100);
    expect(text(view)).toContain('The download did not match.');
    expect(text(view)).not.toContain('Looking at this computer');
  });
});

describe('one primary button to a page', () => {
  it('a card among others is drawn quiet; one that stands alone is primary', async () => {
    const alone = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: IDLE });
    const quiet = await card({ [SCAN]: missing(RUNNABLE), [PROGRESS]: IDLE }, { quiet: true });
    const variantOf = (view: Mounted): string | null =>
      must(view.container.querySelector('[data-install-run]'), 'button').getAttribute('data-variant');
    // The secondary look is the button's resting style and carries no data-variant; primary carries it.
    expect(variantOf(alone.view)).toBe('primary');
    expect(variantOf(quiet.view)).toBeNull();
  });
});

describe('the size a plan names', () => {
  it('reads one from the plan’s own sentence, and nothing when it names none', () => {
    expect(sizeOfPlan('download it (116 MB)')).toBe('116 MB');
    expect(sizeOfPlan('about 1.2 GB')).toBe('1.2 GB');
    expect(sizeOfPlan('npm i -g @openai/codex')).toBeUndefined();
  });
});
