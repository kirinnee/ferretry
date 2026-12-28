import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type ReactNode, useState } from 'react';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted, mount } from '@ferretry/app/testing';
import type { StepCall } from '../../../contract/index.ts';
import {
  type HostToolRow,
  type HostToolsView,
  HostToolsViewSchema,
  type InstallJob,
  type ToolId,
  type ToolRow,
  type ToolsView,
  ToolsViewSchema,
} from '../../../contract/index.ts';
import { stepHarness } from '../../../contract/testing/index.ts';
import { optionalGapsLine } from '../../../app/features/host-tools/host-tools-model.ts';
import { ToolsList } from '../../../app/features/host-tools/tools-list.tsx';
import {
  byHandPlan,
  byHandRows,
  initialTicks,
  mainLabel,
  pressIds,
  showsInFirstRun,
  titleOf,
  whatRuns,
} from '../../../app/features/host-tools/tools-model.ts';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

// ─── the tools page ──────────────────────────────────────────────────────────────────────────────────────────────

const PRELUDE = ['exec </dev/null', "echo '@@begin'"];
const END = ["echo '@@end'"];

const tool = (over: Partial<ToolRow> & Pick<ToolRow, 'id'>): ToolRow => ({
  label: over.id,
  use: `what ${over.id} is for`,
  need: 'recommended',
  state: 'missing',
  get: { command: `one ${over.id} install ${over.id}`, from: [`${over.id} from this system’s own package source`] },
  ...over,
});
const present = (id: ToolId, need: ToolRow['need'] = 'recommended'): ToolRow => ({
  id,
  label: id,
  use: `what ${id} is for`,
  need,
  state: 'present',
});
const viewOf = (tools: readonly ToolRow[], job?: InstallJob, manager: ToolsView['manager'] = 'apt'): ToolsView =>
  ToolsViewSchema.parse({
    platform: 'linux',
    manager,
    tools,
    prelude: PRELUDE,
    end: END,
    ...(job ? { job } : {}),
  });

const tmux = tool({ id: 'tmux', need: 'required' });
const git = tool({ id: 'git' });
const gh = tool({ id: 'gh', need: 'extra' });
const cloudByHand = tool({ id: 'cloudflared', need: 'extra', get: { byHand: 'Follow Cloudflare’s own steps' } });

describe('one line for all', () => {
  const needed = (id: ToolId, hand: string) => tool({ id, get: { byHand: hand }, hand });
  const sudoFirst = { handFirst: 'sudo apt-get update' };

  it('joins the update line and the hand line of each needed or recommended tool by " ; " on ONE line, and lists an extra apart', () => {
    const base = viewOf([
      needed('tmux', 'sudo apt-get install -y tmux'),
      needed('git', 'sudo apt-get install -y git'),
      tool({
        id: 'gh',
        need: 'extra',
        get: { byHand: 'sudo apt-get install -y gh' },
        hand: 'sudo apt-get install -y gh',
      }),
    ]);
    const plan = byHandPlan({ ...base, ...sudoFirst });
    expect(plan.all).toBe('sudo apt-get update ; sudo apt-get install -y tmux ; sudo apt-get install -y git');
    expect(plan.all).not.toContain('\n');
    expect(plan.extras.map(row => [row.id, row.line])).toEqual([['gh', 'sudo apt-get install -y gh']]);
  });

  it('no update line when the system needs none, and nothing when no tool has a hand line', () => {
    expect(byHandPlan(viewOf([needed('tmux', 'nix profile install nixpkgs#tmux')])).all).toBe(
      'nix profile install nixpkgs#tmux',
    );
    expect(byHandPlan(viewOf([tmux])).all).toBe('');
  });
});

describe('the tools page decisions', () => {
  it('the first-run page shows only when a needed or recommended tool is missing; an extra alone never opens it', () => {
    expect(showsInFirstRun(viewOf([present('tmux', 'required'), gh]))).toBe(false);
    expect(showsInFirstRun(viewOf([present('tmux', 'required'), git]))).toBe(true);
    expect(showsInFirstRun(viewOf([tmux]))).toBe(true);
  });

  it('ticks every needed and recommended tool Ferretry can get, never an extra and never one that has only a line for a terminal', () => {
    const v = viewOf([tmux, git, gh, cloudByHand, tool({ id: 'chrome', get: { byHand: 'a line' } })]);
    expect(initialTicks(v)).toEqual(['tmux', 'git']);
    expect(pressIds(v, ['tmux', 'gh', 'cloudflared', 'chrome'])).toEqual(['tmux', 'gh']);
  });

  it('says how many tools are missing and what the button does', () => {
    expect(titleOf(viewOf([tmux]))).toBe('One tool is missing');
    expect(titleOf(viewOf([tmux, git]))).toBe('A few tools are missing');
    expect(mainLabel(1)).toBe('Install 1 tool');
    expect(mainLabel(4)).toBe('Install 4 tools');
  });

  it('"What runs" is the whole script: the fixed lines, the ticked tools’ lines in order, the fixed end; and where each comes from', () => {
    const v = viewOf([tmux, git, gh]);
    const shown = whatRuns(v, ['git', 'tmux']);
    expect(shown?.lines).toBe(
      ['exec </dev/null', "echo '@@begin'", 'one tmux install tmux', 'one git install git', "echo '@@end'"].join('\n'),
    );
    expect(shown?.from).toEqual([
      'tmux from this system’s own package source',
      'git from this system’s own package source',
    ]);
    expect(whatRuns(v, [])).toBeUndefined();
  });

  it('a tool with only a line for a terminal is listed with that line', () => {
    expect(byHandRows(viewOf([tmux, cloudByHand]))).toEqual([
      { id: 'cloudflared', label: 'cloudflared', line: 'Follow Cloudflare’s own steps' },
    ]);
  });
});

/** The button that stands IN a line (the bottom button only goes on): "Try again" in the failed row, "Check again" in the line to paste. */
const pressHere = async (selector = '[data-tools-again-here]'): Promise<void> => {
  await interact(() => view?.container.querySelector<HTMLButtonElement>(selector)?.click());
};
const lastAct = (calls: readonly StepCall[]) => {
  const acts = calls.filter(call => call.kind === 'act');
  const last = acts.at(-1);
  return last?.kind === 'act' ? last.spec : undefined;
};
/** The page's timers are a manual clock here: `wait(ms)` moves it in short steps with a turn of the loop between them, so no real time passes. */
let pageClock: ManualClock | null = null;
beforeEach(() => {
  pageClock = installManualClock();
});
afterEach(() => {
  pageClock?.restore();
  pageClock = null;
});
const wait = (ms = 40): Promise<void> =>
  interact(async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    for (let left = ms; left > 0; left -= 10) {
      pageClock?.advance(Math.min(10, left));
      for (let turn = 0; turn < 3; turn += 1) await new Promise<void>(resolve => setImmediate(resolve));
    }
  });
const text = (): string => view?.container.textContent ?? '';

const job = (state: InstallJob['state'], tools: InstallJob['tools']): InstallJob => ({ id: 'tools-1', state, tools });

describe('ToolsList in the first run', () => {
  it('skips itself as not-needed, drawing nothing, when only an extra is missing', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => viewOf([present('tmux', 'required'), gh])}
        install={async () => job('running', [])}
      />,
    );
    expect(harness.decision).toBe('skipped');
    expect(harness.skippedWhy).toBe('not-needed');
    expect(text()).toBe('');
  });

  it('shows the missing tools, the shell’s button is the press with the count, and the page adds no word of its own for leaving (the frame’s Skip for now)', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => viewOf([tmux, git, gh])}
        install={async () => job('running', [])}
      />,
    );
    expect(harness.decision).toBe('shown');
    expect(text()).toContain('tmux');
    expect(text()).toContain('what git is for');
    const act = lastAct(harness.calls);
    expect(act?.label).toBe('Install 2 tools');
    expect(act?.quiet).toBeUndefined();
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words?.title : '').toBe('A few tools are missing');
  });

  it('the press sends exactly the ticked ids, shows each row’s own state while it runs and says "Here" only from the machine’s reading', async () => {
    const harness = stepHarness();
    const sent: ToolId[][] = [];
    let reads = 0;
    const read = async (): Promise<ToolsView> => {
      reads += 1;
      if (reads === 1) return viewOf([tmux, git, gh]);
      if (reads === 2)
        return viewOf(
          [tmux, git],
          job('running', [
            { id: 'tmux', state: 'installing' },
            { id: 'git', state: 'waiting' },
          ]),
        );
      return viewOf(
        [present('tmux', 'required'), present('git')],
        job('finished', [
          { id: 'tmux', state: 'here' },
          { id: 'git', state: 'here' },
        ]),
      );
    };
    view = await mount(
      <ToolsList
        step={harness.host}
        read={read}
        install={async ids => {
          sent.push([...ids]);
          return job('running', [
            { id: 'tmux', state: 'waiting' },
            { id: 'git', state: 'waiting' },
          ]);
        }}
        pollMs={10}
      />,
    );
    await interact(() => lastAct(harness.calls)?.onClick());
    expect(sent).toEqual([['tmux', 'git']]);
    await wait(80);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(text()).toContain('Installed');
    expect(text()).not.toContain('Here');
    expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="tools-list"]')?.getAttribute('data-outcome')).toBe('done');
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words : undefined).toMatchObject({
      title: 'Your tools are ready',
      line: 'Everything Ferretry needs is on this computer.',
    });
  });

  it('a tool that did not work keeps its reason and its line, and the button says Try again for that one only', async () => {
    const harness = stepHarness();
    const sent: ToolId[][] = [];
    const finished = job('finished', [
      { id: 'tmux', state: 'here' },
      {
        id: 'git',
        state: 'failed',
        why: 'It did not install. The line below is the way to try it in your own terminal.',
        byHand: 'sudo apt-get install -y git',
      },
    ]);
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => viewOf([present('tmux', 'required'), git], finished)}
        install={async ids => {
          sent.push([...ids]);
          return job('running', [{ id: 'git', state: 'waiting' }]);
        }}
        pollMs={10}
      />,
    );
    // a finished job from an earlier press is not shown again; press, then read the finished one
    await interact(() => lastAct(harness.calls)?.onClick());
    await wait(60);
    expect(text()).toContain('Not installed');
    expect(text()).toContain('Or run this in your own terminal, then press Try again.');
    expect(text()).toContain('sudo apt-get install -y git');
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words?.title : '').toBe('One tool did not install');
    // the bottom button only goes on and is not lit; "Try again" stands in the failed row, and what is here is one quiet line
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).toBe(true);
    expect(text()).toContain('Installed: tmux.');
    await pressHere();
    expect(sent.at(-1)).toEqual(['git']);
  });

  it('with only a line for the terminal "Check again" stands in that line and the bottom button is a dark Next: it reads the machine and, when everything is there, says so and Next is lit', async () => {
    const harness = stepHarness();
    let reads = 0;
    const byHandOnly = viewOf([
      tool({
        id: 'tmux',
        need: 'required',
        get: { byHand: 'sudo apt-get install -y tmux' },
        hand: 'sudo apt-get install -y tmux',
      }),
    ]);
    const read = async (): Promise<ToolsView> => {
      reads += 1;
      return reads === 1 ? byHandOnly : viewOf([present('tmux', 'required')]);
    };
    view = await mount(<ToolsList step={harness.host} read={read} install={async () => job('running', [])} />);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).toBe(true);
    expect(lastAct(harness.calls)?.quiet).toBeUndefined();
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words?.line : '').toMatch(
      /^Open a terminal on .+ and paste this line, then press Check again\.$/,
    );
    // the missing tool is named above the line, with what it is for, as a list without tick boxes
    expect(text()).toContain('what tmux is for');
    expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(text()).not.toContain('All of them');
    await pressHere();
    await wait(20);
    expect(reads).toBe(2);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).not.toBe(true);
    expect(harness.decision).toBe('shown');
    const after = harness.calls.findLast(call => call.kind === 'say');
    expect(after?.kind === 'say' ? after.words?.title : '').toBe('Your tools are ready');
  });

  describe('after a press: only what did not install has a row and a round chip', () => {
    const mountFailed = async (tools: readonly ToolRow[], finished: InstallJob) => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => viewOf(tools, finished)}
          install={async () => finished}
          pollMs={10}
        />,
      );
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(60);
      return harness;
    };
    const chrome = tool({ id: 'chrome', label: 'Google Chrome' });

    it("two failed, two there: two rows with the failed chip, one Try again under them, what is here in ONE quiet line, the reason the daemon's or ours", async () => {
      await mountFailed(
        [present('tmux', 'required'), present('x11'), git, chrome],
        job('finished', [
          { id: 'tmux', state: 'here' },
          { id: 'x11', state: 'here' },
          { id: 'git', state: 'failed', byHand: 'sudo apt-get install -y git' },
          { id: 'chrome', state: 'failed', why: 'The download was blocked.', byHand: 'sudo apt-get install -y chrome' },
        ]),
      );
      const rows = [...(view?.container.querySelectorAll('[data-tools-rows] li[data-tool]') ?? [])];
      expect(rows.map(row => row.getAttribute('data-tool'))).toEqual(['git', 'chrome']);
      expect(view?.container.querySelectorAll('.fy-tp-chip[data-state="failed"]')).toHaveLength(2);
      expect(text()).toContain('Installed: tmux, x11.');
      expect(text()).toContain('It did not install. Its line under Do it yourself shows why.');
      expect(text()).toContain('The download was blocked.');
      expect(view?.container.querySelectorAll('[data-tools-again-here]')).toHaveLength(1);
    });

    it('all failed: no "Installed:" line', async () => {
      await mountFailed(
        [git],
        job('finished', [{ id: 'git', state: 'failed', byHand: 'sudo apt-get install -y git' }]),
      );
      expect(text()).not.toContain('Installed:');
      expect(view?.container.querySelectorAll('.fy-tp-chip[data-state="failed"]')).toHaveLength(1);
      expect(view?.container.querySelectorAll('[data-tools-again-here]')).toHaveLength(1);
    });

    it('a failure the system gave no line for says only that it did not install', async () => {
      await mountFailed([git], job('finished', [{ id: 'git', state: 'failed' }]));
      expect(text()).toContain('It did not install.');
      expect(text()).not.toContain('Its line under Do it yourself');
    });
  });

  it('after a look that finds a tool still missing "Check again" (in its line) stays and the bottom button stays dark', async () => {
    const harness = stepHarness();
    const missing = viewOf([
      tool({
        id: 'tmux',
        need: 'required',
        get: { byHand: 'sudo apt-get install -y tmux' },
        hand: 'sudo apt-get install -y tmux',
      }),
    ]);
    view = await mount(
      <ToolsList step={harness.host} read={async () => missing} install={async () => job('running', [])} />,
    );
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).toBe(true);
    await pressHere();
    await wait(20);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).toBe(true);
  });

  it('done says "everything" only when the fresh reading has every needed and recommended tool: else "Installed" and what is still missing', async () => {
    const harness = stepHarness();
    // a second browser pressed first with a shorter list: the job has only tmux and git, Chrome is still missing
    const left = viewOf(
      [present('tmux', 'required'), present('git'), tool({ id: 'chrome', label: 'Google Chrome' })],
      job('finished', [
        { id: 'tmux', state: 'here' },
        { id: 'git', state: 'here' },
      ]),
    );
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => left}
        install={async () =>
          job('finished', [
            { id: 'tmux', state: 'here' },
            { id: 'git', state: 'here' },
          ])
        }
      />,
    );
    await interact(() => lastAct(harness.calls)?.onClick());
    await wait(20);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words : undefined).toMatchObject({
      title: 'Installed',
      line: 'Google Chrome is not installed. You can get it later in Settings, Computer tools.',
    });
  });

  it('no known package manager: the sentence is WORDS: no code block, no copy button, never joined', async () => {
    const harness = stepHarness();
    const words = 'Install tmux with your system’s package manager. Ferretry does not know which one this system uses.';
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () =>
          viewOf(
            [
              tool({ id: 'tmux', need: 'required', get: { byHand: words } }),
              tool({
                id: 'git',
                get: {
                  byHand:
                    'Install git with your system’s package manager. Ferretry does not know which one this system uses.',
                },
              }),
            ],
            undefined,
            'none',
          )
        }
        install={async () => job('running', [])}
      />,
    );
    expect(text()).toContain(words);
    expect(view.container.querySelector('pre, code')).toBeNull();
    expect(view.container.querySelector('[aria-label^="Copy"]')).toBeNull();
    expect(text()).not.toContain(' ; ');
  });

  it("no amber sentence about tmux: its own row says it is needed (the daemon's words), also after a job that did not get it", async () => {
    const harness = stepHarness();
    const failed = job('finished', [
      {
        id: 'tmux',
        state: 'failed',
        why: 'The system did not let the install start. Nothing was changed.',
        byHand: 'sudo apt-get install -y tmux',
      },
    ]);
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => viewOf([tmux], failed)}
        install={async () => failed}
        pollMs={10}
      />,
    );
    await interact(() => lastAct(harness.calls)?.onClick());
    await wait(60);
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(view.container.querySelector('[data-tools-again-here]')?.textContent).toBe('Try again');
    expect(text()).not.toContain('Without tmux no ferret can start yet.');
    expect(text()).toContain('tmux');
  });

  describe('the password part: one field where sudo asks, nothing where it does not', () => {
    const asks = (job?: InstallJob, until?: string): ToolsView =>
      ToolsViewSchema.parse({
        ...viewOf([present('git'), tool({ id: 'tmux', need: 'required', hand: 'sudo apt-get install -y tmux' })], job),
        handFirst: 'sudo apt-get update',
        password: { computer: 'sam-laptop', user: 'sam', ...(until === undefined ? {} : { pausedUntil: until }) },
      });
    const field = (): HTMLInputElement | null => view?.container.querySelector('input[type="password"]') ?? null;
    /** The press where sudo asks does not install: it shows the password view (the one place of the field). */
    const toAsk = async (harness: ReturnType<typeof stepHarness>): Promise<void> => {
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(20);
    };
    const typeInto = async (value: string): Promise<void> => {
      await interact(() => {
        const input = field();
        if (input === null) throw new Error('no field');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    it('the press asks for the password on a view of its own (title, who and what, ONE masked field, What runs closed); Install waits for a password; Back returns to the list with its ticks', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => job('running', [])} />,
      );
      // before the press: a list, no field, no words about a password
      expect(field()).toBeNull();
      expect(text()).not.toContain('Goes to sudo once');
      expect(lastAct(harness.calls)?.label).toBe('Install 1 tool');
      expect(lastAct(harness.calls)?.disabled).not.toBe(true);
      await toAsk(harness);
      const said = harness.calls.findLast(call => call.kind === 'say');
      expect(said?.kind === 'say' ? said.words?.title : '').toBe('Your computer’s password');
      expect(said?.kind === 'say' ? said.words?.line : '').toContain('To install on sam-laptop: ');
      expect(view.container.querySelector('label[for="tools-password-field"]')?.textContent).toBe('Password of sam');
      expect(view.container.querySelectorAll('input[type="password"]')).toHaveLength(1);
      expect(field()?.getAttribute('autocomplete')).toBe('off');
      expect(text()).toContain('Goes to sudo once. Not kept.');
      expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
      expect(view.container.querySelector('[data-tools-what-runs]')?.hasAttribute('open')).toBe(false);
      // the own-terminal way stays, closed under "Do it yourself"
      expect(text()).toContain('Do it yourself');
      expect(text()).toContain('sudo apt-get update ; sudo apt-get install -y tmux');
      expect(view.container.querySelector('[aria-label="Copy this line"]')).not.toBeNull();
      expect(lastAct(harness.calls)?.label).toBe('Install');
      expect(lastAct(harness.calls)?.disabled).toBe(true);
      // Back: the list again, ticks kept, the field gone
      await interact(() => lastAct(harness.calls)?.quiet?.onClick());
      expect(field()).toBeNull();
      expect(view.container.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')?.checked).toBe(
        true,
      );
      expect(lastAct(harness.calls)?.label).toBe('Install 1 tool');
    });

    it('no password in the view: no field and no words about one', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => viewOf([tmux])} install={async () => job('running', [])} />,
      );
      expect(field()).toBeNull();
      expect(text()).not.toContain('password');
    });

    it('Send: the password goes with the press as the one argument, the field is empty at once, and nothing of it stays in the page', async () => {
      const harness = stepHarness();
      const sent: Array<string | undefined> = [];
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => asks()}
          install={async (_ids, password) => {
            sent.push(password);
            return job('running', [{ id: 'tmux', state: 'waiting' }]);
          }}
        />,
      );
      await toAsk(harness);
      await typeInto(' MARKER-pw 9 ');
      expect(lastAct(harness.calls)?.disabled).not.toBe(true);
      await interact(() => lastAct(harness.calls)?.onClick());
      expect(sent).toEqual([' MARKER-pw 9 ']);
      expect(field()?.value ?? '').toBe('');
      expect(view.container.innerHTML).not.toContain('MARKER-pw');
    });

    it('the field is emptied when the page goes to the background', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => job('running', [])} />,
      );
      await toAsk(harness);
      await typeInto('MARKER-pw');
      expect(field()?.value).toBe('MARKER-pw');
      await interact(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(field()?.value).toBe('');
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    });

    it('two minutes without an answer: the field is emptied and closed, nothing was changed, and Try again brings it back', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => job('running', [])} />,
      );
      await toAsk(harness);
      await typeInto('MARKER-pw');
      await interact(() => {
        pageClock?.advance(125_000);
      });
      await wait(20);
      expect(field()).toBeNull();
      expect(text()).toContain('Ended after two minutes without an answer. Nothing was changed.');
      // "Try again" stands in the sentence of the two minutes; the bottom Install is dark until a password is typed
      expect(view.container.querySelector('[data-tools-timed-out] button')?.textContent).toBe('Try again');
      expect(lastAct(harness.calls)?.disabled).toBe(true);
      await pressHere('[data-tools-timed-out] button');
      expect(field()?.value).toBe('');
    });

    it('a wrong password: said plainly with the tries left, the field empty again, the line for the own terminal kept', async () => {
      const harness = stepHarness();
      const wrong: InstallJob = {
        ...job('finished', [
          {
            id: 'tmux',
            state: 'failed',
            why: 'That password was not accepted. Nothing was changed.',
            byHand: 'sudo apt-get install -y tmux',
          },
        ]),
        refused: 'wrong-password',
        triesLeft: 2,
      };
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => wrong} pollMs={10} />,
      );
      await toAsk(harness);
      await typeInto('nope');
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(60);
      expect(text()).toContain('That password was not accepted. Nothing was changed. 2 tries left.');
      expect(field()?.value).toBe('');
      expect(lastAct(harness.calls)?.label).toBe('Install');
      expect(lastAct(harness.calls)?.disabled).toBe(true);
    });

    it('Back empties the field: what was typed is not kept, and the next view starts with a dark Install', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => job('running', [])} />,
      );
      await toAsk(harness);
      await typeInto('MARKER-back');
      await interact(() => lastAct(harness.calls)?.quiet?.onClick());
      expect(field()).toBeNull();
      await toAsk(harness);
      expect(field()?.value).toBe('');
      expect(lastAct(harness.calls)?.disabled).toBe(true);
      expect(view.container.innerHTML).not.toContain('MARKER-back');
    });

    it('the step is left: the field is emptied when the page goes away', async () => {
      const harness = stepHarness();
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => job('running', [])} />,
      );
      await toAsk(harness);
      await typeInto('MARKER-left');
      const el = field();
      await view.unmount();
      view = undefined;
      expect(el?.value).toBe('');
    });

    it('the system gave no account name: the words say "your password", never a made-up name', async () => {
      view = await mount(
        <ToolsList
          read={async () =>
            ToolsViewSchema.parse({
              ...viewOf([present('git'), tool({ id: 'tmux', need: 'required', hand: 'sudo apt-get install -y tmux' })]),
              password: { computer: 'sam-laptop' },
            })
          }
          install={async () => job('running', [])}
        />,
      );
      await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-tools-press]')?.click());
      await wait(20);
      expect(text()).toContain('To install on sam-laptop: ');
      expect(text()).not.toContain(', as ');
      expect(text()).not.toContain('Password of');
      expect(text()).not.toMatch(/unknown|this user/);
    });

    it('while the daemon says it pauses: no field, the pause said with a clock time (never "in 15 minutes"), only the own terminal', async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => asks(undefined, until)}
          install={async () => job('running', [])}
        />,
      );
      expect(field()).toBeNull();
      expect(text()).toMatch(/Too many wrong passwords\. You can try again at \w{3} \d{1,2}:\d{2} [AP]M/);
      expect(text()).not.toContain('15 minutes');
    });

    it('the pause ends on an open page: at that moment the machine is read again and the field is back', async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 60_000).toISOString();
      let paused = true;
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => asks(undefined, paused ? until : undefined)}
          install={async () => job('running', [])}
        />,
      );
      expect(field()).toBeNull();
      expect(lastAct(harness.calls)?.disabled).toBe(true);
      paused = false;
      await interact(() => {
        pageClock?.advance(61_000);
      });
      await wait(40);
      expect(lastAct(harness.calls)?.disabled).not.toBe(true);
      await toAsk(harness);
      expect(field()?.value).toBe('');
      expect(text()).not.toContain('Too many wrong passwords');
    });

    it("the page's clock runs ahead: the first read after the moment still says paused, the next one does not: the field is back", async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 60_000).toISOString();
      let reads = 0;
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => {
            reads += 1;
            return asks(undefined, reads <= 2 ? until : undefined);
          }}
          install={async () => job('running', [])}
        />,
      );
      expect(field()).toBeNull();
      await interact(() => {
        pageClock?.advance(61_000);
      });
      await wait(40);
      expect(field()).toBeNull();
      await interact(() => {
        pageClock?.advance(5_100);
      });
      await wait(40);
      await toAsk(harness);
      expect(field()?.value).toBe('');
      expect(text()).not.toContain('Too many wrong passwords');
    });

    it('the read after the moment FAILS: the page asks again a few seconds later, and the field is back', async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 60_000).toISOString();
      let reads = 0;
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => {
            reads += 1;
            if (reads === 2) throw new Error('offline');
            return asks(undefined, reads === 1 ? until : undefined);
          }}
          install={async () => job('running', [])}
        />,
      );
      await interact(() => {
        pageClock?.advance(61_000);
      });
      await wait(40);
      expect(field()).toBeNull();
      await interact(() => {
        pageClock?.advance(5_100);
      });
      await wait(40);
      await toAsk(harness);
      expect(field()?.value).toBe('');
    });

    it('opened fresh DURING the pause: the frame button is dead and nothing can be sent', async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      const sent: ToolId[][] = [];
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => asks(undefined, until)}
          install={async ids => {
            sent.push([...ids]);
            return job('running', []);
          }}
        />,
      );
      expect(lastAct(harness.calls)?.disabled).toBe(true);
      expect(sent).toEqual([]);
    });

    it('opened fresh DURING the pause, in Settings (no frame): the page button is dead', async () => {
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      view = await mount(
        <ToolsList read={async () => asks(undefined, until)} install={async () => job('running', [])} />,
      );
      const press = view.container.querySelector<HTMLButtonElement>('[data-tools-press]');
      expect(press).not.toBeNull();
      expect(press?.disabled).toBe(true);
    });

    it('the third wrong password: the answer carries no pause yet, so the page reads once more and then shows the clock time', async () => {
      const harness = stepHarness();
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      const paused: InstallJob = {
        ...job('finished', [
          {
            id: 'tmux',
            state: 'failed',
            why: 'That password was not accepted. Nothing was changed.',
            byHand: 'sudo apt-get install -y tmux',
          },
        ]),
        refused: 'paused',
      };
      let pressed = false;
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () => asks(undefined, pressed ? until : undefined)}
          install={async () => {
            pressed = true;
            return paused;
          }}
          pollMs={10}
        />,
      );
      await toAsk(harness);
      await typeInto('nope');
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(60);
      expect(field()).toBeNull();
      expect(text()).toMatch(/You can try again at \w{3} \d{1,2}:\d{2} [AP]M/);
    });

    it('everything ticked is here and an extra is still missing: NO field and, two minutes later, no "Ended" words', async () => {
      const harness = stepHarness();
      const done = job('finished', [{ id: 'tmux', state: 'here' }]);
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () =>
            ToolsViewSchema.parse({
              ...viewOf([present('tmux', 'required'), tool({ id: 'gh', need: 'extra' })], done),
              password: { computer: 'sam-laptop', user: 'sam' },
            })
          }
          install={async () => done}
          pollMs={10}
        />,
      );
      await wait(40);
      expect(field()).toBeNull();
      await interact(() => {
        pageClock?.advance(125_000);
      });
      await wait(20);
      expect(text()).not.toContain('Ended after two minutes');
      expect(field()).toBeNull();
    });

    it('nothing ticked (only an extra is missing): no field', async () => {
      view = await mount(
        <ToolsList
          read={async () =>
            ToolsViewSchema.parse({
              ...viewOf([present('tmux', 'required'), tool({ id: 'gh', need: 'extra' })]),
              password: { computer: 'sam-laptop', user: 'sam' },
            })
          }
          install={async () => job('running', [])}
        />,
      );
      await wait(20);
      expect(field()).toBeNull();
    });

    /** True when `first` stands before `second` in the page (the field must be seen before the tools it is for). */
    const before = (first: Element | null, second: Element | null): boolean =>
      first !== null &&
      second !== null &&
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    it('in Settings the same: the press shows the password view in place of the list, Back brings the list', async () => {
      view = await mount(<ToolsList read={async () => asks()} install={async () => job('running', [])} />);
      expect(field()).toBeNull();
      const firstTool = view.container.querySelector('input[type="checkbox"], [data-tools-rows]');
      expect(firstTool).not.toBeNull();
      await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-tools-press]')?.click());
      await wait(20);
      expect(field()).not.toBeNull();
      expect(text()).toContain('Your computer’s password');
      expect(view.container.querySelector('input[type="checkbox"]')).toBeNull();
      expect(view.container.querySelector<HTMLButtonElement>('[data-tools-press]')?.disabled).toBe(true);
      await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-tools-back]')?.click());
      expect(field()).toBeNull();
      expect(view.container.querySelector('input[type="checkbox"]')).not.toBeNull();
    });

    it('after a wrong password the sentence stands at the field, ONCE, and Back brings the list', async () => {
      const harness = stepHarness();
      const wrong: InstallJob = {
        ...job('finished', [
          {
            id: 'tmux',
            state: 'failed',
            why: 'That password was not accepted. Nothing was changed.',
            byHand: 'sudo apt-get install -y tmux',
          },
        ]),
        refused: 'wrong-password',
        triesLeft: 2,
      };
      view = await mount(
        <ToolsList step={harness.host} read={async () => asks()} install={async () => wrong} pollMs={10} />,
      );
      await toAsk(harness);
      await typeInto('nope');
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(60);
      // the view of the password again: the sentence stands at the field, ONCE, and no rows stand beside it
      expect(view.container.querySelector('[data-tools-rows]')).toBeNull();
      expect(before(view.container.querySelector('[data-tools-wrong-password]'), field())).toBe(true);
      expect(text().split('That password was not accepted').length - 1).toBe(1);
      // Back: the list again
      await interact(() => lastAct(harness.calls)?.quiet?.onClick());
      expect(field()).toBeNull();
      expect(view.container.querySelector('input[type="checkbox"]')).not.toBeNull();
    });

    it('the pause sentence stands above the list of tools (the press is dead, so no password view opens)', async () => {
      const until = new Date(Date.now() + 15 * 60_000).toISOString();
      view = await mount(
        <ToolsList read={async () => asks(undefined, until)} install={async () => job('running', [])} />,
      );
      const firstTool = view.container.querySelector('input[type="checkbox"], [data-tools-rows]');
      expect(before(view.container.querySelector('[data-tools-paused]'), firstTool)).toBe(true);
    });

    it('after a wrong password "What runs" stays, for exactly the ids Try again will send, with the field', async () => {
      const harness = stepHarness();
      const sent: ToolId[][] = [];
      const wrong: InstallJob = {
        ...job('finished', [
          {
            id: 'tmux',
            state: 'failed',
            why: 'That password was not accepted. Nothing was changed.',
            byHand: 'sudo apt-get install -y tmux',
          },
        ]),
        refused: 'wrong-password',
        triesLeft: 2,
      };
      view = await mount(
        <ToolsList
          step={harness.host}
          read={async () =>
            ToolsViewSchema.parse({
              ...asks(),
              tools: [present('git'), tool({ id: 'tmux', need: 'required' }), tool({ id: 'jq', need: 'extra' })],
            })
          }
          install={async ids => {
            sent.push([...ids]);
            return wrong;
          }}
          pollMs={10}
        />,
      );
      await toAsk(harness);
      await typeInto('nope');
      await interact(() => lastAct(harness.calls)?.onClick());
      await wait(60);
      expect(field()).not.toBeNull();
      const runs = view.container.querySelector('[data-tools-what-runs]');
      expect(runs).not.toBeNull();
      expect(runs?.textContent).toContain('one tmux install tmux');
      expect(runs?.textContent).not.toContain('one jq');
      await typeInto('again');
      await interact(() => lastAct(harness.calls)?.onClick());
      expect(sent.at(-1)).toEqual(['tmux']);
    });
  });

  describe('a frame that REALLY draws the page anew on every say and act', () => {
    /** The real frame draws the list again each time the page speaks or sets its button; this host does it on EVERY call (the worst case). */
    const drawAgain = (): {
      readonly calls: { say: number; act: number };
      readonly press: () => void;
      readonly page: (props: Parameters<typeof ToolsList>[0]) => ReactNode;
    } => {
      const calls = { say: 0, act: 0 };
      const inner = stepHarness().host;
      let last: Parameters<NonNullable<typeof inner.act>>[0] = null;
      let redraw: () => void = () => undefined;
      const host = {
        ...inner,
        say: (words: Parameters<NonNullable<typeof inner.say>>[0]): void => {
          calls.say += 1;
          inner.say?.(words);
          redraw();
        },
        act: (spec: Parameters<NonNullable<typeof inner.act>>[0]): void => {
          calls.act += 1;
          last = spec;
          inner.act?.(spec);
          redraw();
        },
      };
      const Frame = (props: Parameters<typeof ToolsList>[0]): ReactNode => {
        const [, setN] = useState(0);
        redraw = () => setN(n => n + 1);
        return <ToolsList {...props} step={host} />;
      };
      return { calls, press: () => last?.onClick(), page: Frame };
    };
    const failedTmux = (refused?: 'wrong-password'): InstallJob => ({
      ...job('finished', [
        { id: 'tmux', state: 'failed', why: 'It did not install.', byHand: 'sudo apt-get install -y tmux' },
      ]),
      ...(refused === undefined ? {} : { refused, triesLeft: 2 }),
    });

    it('after a failed install the calls come to rest (no endless drawing)', async () => {
      const { calls, press, page: Frame } = drawAgain();
      view = await mount(
        <Frame read={async () => viewOf([tmux], failedTmux())} install={async () => failedTmux()} pollMs={10} />,
      );
      await wait(40);
      await interact(press);
      await wait(80);
      const rest = { ...calls };
      await wait(200);
      expect(calls).toEqual(rest);
      expect(rest.act).toBeLessThan(30);
      expect(rest.say).toBeLessThan(30);
    });

    it('after a wrong password the calls come to rest as well', async () => {
      const { calls, press, page: Frame } = drawAgain();
      const withPassword = ToolsViewSchema.parse({
        ...viewOf([tmux]),
        handFirst: 'sudo apt-get update',
        password: { computer: 'sam-laptop', user: 'sam' },
      });
      view = await mount(
        <Frame read={async () => withPassword} install={async () => failedTmux('wrong-password')} pollMs={10} />,
      );
      await wait(40);
      await interact(press);
      await wait(40);
      const input = view.container.querySelector<HTMLInputElement>('input[type="password"]');
      expect(input).not.toBeNull();
      await interact(() => {
        if (input === null) return;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'nope');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await interact(press);
      await wait(80);
      const rest = { ...calls };
      await wait(200);
      expect(calls).toEqual(rest);
      expect(rest.act).toBeLessThan(40);
    });
  });

  describe('the daemon restarted while a job ran (the new daemon has no job)', () => {
    const running = job('running', [
      { id: 'tmux', state: 'here' },
      { id: 'chrome', state: 'installing' },
    ]);

    it('a reading without a job while the page thinks one runs: the job is gone; with Chrome still missing the choice list is back, with one line saying so', async () => {
      const harness = stepHarness();
      let reads = 0;
      const read = async (): Promise<ToolsView> => {
        reads += 1;
        return reads === 1
          ? viewOf([present('tmux', 'required'), tool({ id: 'chrome', label: 'Google Chrome' })], running)
          : viewOf([present('tmux', 'required'), tool({ id: 'chrome', label: 'Google Chrome' })]);
      };
      view = await mount(
        <ToolsList step={harness.host} read={read} install={async () => job('running', [])} pollMs={10} />,
      );
      await wait(60);
      expect(text()).not.toContain('Installing your tools');
      expect(text()).toContain('Ferretry was restarted while it installed. These are still missing.');
      expect(text()).toContain('Google Chrome');
      expect(view.container.querySelector('input[type="checkbox"]')).not.toBeNull();
      expect(lastAct(harness.calls)?.label).toBe('Install 1 tool');
      expect(lastAct(harness.calls)?.busy).not.toBe(true);
    });

    it('the same with everything there: done, with Next', async () => {
      const harness = stepHarness();
      let reads = 0;
      const read = async (): Promise<ToolsView> => {
        reads += 1;
        return reads === 1
          ? viewOf([present('tmux', 'required'), present('chrome')], running)
          : viewOf([present('tmux', 'required'), present('chrome')]);
      };
      view = await mount(
        <ToolsList step={harness.host} read={read} install={async () => job('running', [])} pollMs={10} />,
      );
      await wait(60);
      expect(lastAct(harness.calls)?.label).toBe('Next');
      const said = harness.calls.findLast(call => call.kind === 'say');
      expect(said?.kind === 'say' ? said.words?.title : '').toBe('Your tools are ready');
      expect(text()).not.toContain('Ferretry was restarted');
    });
  });

  it('without tmux and nothing Ferretry can run: the tmux row and its one line, and no amber sentence', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () =>
          viewOf([
            tool({
              id: 'tmux',
              need: 'required',
              get: { byHand: 'sudo apt-get install -y tmux' },
              hand: 'sudo apt-get install -y tmux',
            }),
          ])
        }
        install={async () => job('running', [])}
      />,
    );
    expect(text()).not.toContain('Without tmux no ferret can start yet.');
    expect(text()).toContain('sudo apt-get install -y tmux');
    expect(lastAct(harness.calls)?.label).toBe('Next');
    expect(lastAct(harness.calls)?.disabled).toBe(true);
    expect(view.container.querySelector('[data-tools-again-here]')?.textContent).toBe('Check again');
  });

  it('a machine that does not answer says it could not check, claims nothing, and Check again reads again', async () => {
    const harness = stepHarness();
    let reads = 0;
    const read = async (): Promise<ToolsView> => {
      reads += 1;
      if (reads === 1) throw new Error('offline');
      return viewOf([tmux]);
    };
    view = await mount(<ToolsList step={harness.host} read={read} install={async () => job('running', [])} />);
    expect(text()).toContain('Couldn’t check');
    await interact(() => view?.container.querySelector<HTMLButtonElement>('[data-tools-again]')?.click());
    expect(reads).toBe(2);
    expect(text()).toContain('tmux');
  });

  it('"What runs" stands closed and holds the exact lines', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList step={harness.host} read={async () => viewOf([tmux])} install={async () => job('running', [])} />,
    );
    const details = view.container.querySelector<HTMLDetailsElement>('[data-tools-what-runs]');
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain('one tmux install tmux');
    expect(details?.textContent).toContain("echo '@@begin'");
  });
});

describe('ToolsList in Settings', () => {
  it('says "All tools are here." with Check again when nothing is missing', async () => {
    view = await mount(
      <ToolsList
        read={async () => viewOf([present('tmux', 'required'), present('git')])}
        install={async () => job('running', [])}
      />,
    );
    await wait(0);
    expect(text()).toContain('All tools are here.');
    expect(view.container.querySelector('[data-tools-again]')).not.toBeNull();
    expect(view.container.querySelector('[data-tools-press]')).toBeNull();
  });

  it('draws its own button with the count when something is missing, and an extra stands unticked', async () => {
    const sent: ToolId[][] = [];
    view = await mount(
      <ToolsList
        read={async () => viewOf([present('tmux', 'required'), git, gh])}
        install={async ids => {
          sent.push([...ids]);
          return job('running', [{ id: 'git', state: 'waiting' }]);
        }}
      />,
    );
    const press = view.container.querySelector<HTMLButtonElement>('[data-tools-press]');
    expect(press?.textContent).toBe('Install 1 tool');
    await interact(() => press?.click());
    expect(sent).toEqual([['git']]);
  });
});

// ─── the closing page's line ─────────────────────────────────────────────────────────────────────────────────────

const row = (over: Partial<HostToolRow> & Pick<HostToolRow, 'id'>): HostToolRow => ({
  label: over.id,
  state: 'present',
  needed: 'optional',
  line: `${over.id} is here.`,
  ...over,
});
const hostViewOf = (tools: readonly HostToolRow[]): HostToolsView =>
  HostToolsViewSchema.parse({ platform: 'linux', tools });
const cloudGone = row({
  id: 'cloudflared',
  state: 'missing',
  line: 'The tunnel carrier needs cloudflared.',
  fix: 'Leave it.',
});
const tmuxGone = row({ id: 'tmux', state: 'missing', needed: 'required', line: 'Needs tmux.', fix: 'Install it.' });

describe('optionalGapsLine (the closing page)', () => {
  const unknown = row({ id: 'chrome', state: 'unknown', line: 'Could not tell.' });

  it('names the optional tools that are missing and says where to get them: Settings, Tools', () => {
    expect(optionalGapsLine(hostViewOf([cloudGone, row({ id: 'git' })]))).toBe(
      'Optional tools not on this machine: cloudflared (the tunnel). Each adds one feature. Get them in Settings, Computer tools.',
    );
  });

  it('names a tool the way a person reads it (its label), not its id', () => {
    expect(
      optionalGapsLine(
        hostViewOf([row({ id: 'chrome', label: 'Google Chrome', state: 'missing', line: 'No browser pages.' })]),
      ),
    ).toContain('Optional tools not on this machine: Google Chrome (browser pages).');
  });

  it('says a tool it could not check was not checked, and never calls it fine', () => {
    expect(optionalGapsLine(hostViewOf([unknown]))).toBe(
      'Optional tools that could not be checked: chrome (browser pages). To look again, run fy onboard --check on this machine.',
    );
    expect(optionalGapsLine(hostViewOf([cloudGone, unknown]))).toContain('Could not be checked');
    expect(optionalGapsLine(hostViewOf([unknown]))).not.toContain('Settings');
    expect(optionalGapsLine(hostViewOf([cloudGone, unknown]))).toContain('Get them in Settings, Computer tools.');
  });

  it('says nothing when every optional tool is here, or only a required one is missing', () => {
    expect(optionalGapsLine(hostViewOf([row({ id: 'git' })]))).toBeUndefined();
    expect(optionalGapsLine(hostViewOf([tmuxGone]))).toBeUndefined();
  });
});

describe('ToolsList: Nix is its own first step (first run), the box stays in Settings', () => {
  const folder = { nix: '/nix', programs: '/home/sam/.local/share/ferretry/nix/0954f7ee2f6b/profile' };
  const look = (more: object = {}) => ({
    there: false,
    ours: false,
    fits: true,
    prelude: ['a line as root'],
    end: [],
    install: { version: '2.36.1', sizeMb: 400 },
    way: 'nix',
    folder,
    ...more,
  });
  const viaNix = (id: ToolId, need: ToolRow['need'] = 'recommended'): ToolRow =>
    tool({
      id,
      need,
      from: { nix: 'nix', system: 'apt' },
      nixGet: { command: `one ${id} nix`, from: [`${id} from Nix`], root: false },
    });
  const nixView = (tools: readonly ToolRow[], more: object = {}): ToolsView =>
    ToolsViewSchema.parse({
      platform: 'linux',
      manager: 'apt',
      tools,
      prelude: PRELUDE,
      end: END,
      nix: look(),
      ...more,
    });
  type Call = { ids: readonly ToolId[]; password: string | undefined; way: unknown; step: unknown };
  const standIn = () => {
    const calls: Call[] = [];
    const install = async (ids: readonly ToolId[], password?: string, way?: unknown, step?: unknown) => {
      calls.push({ ids, password, way, step });
      return job(
        'running',
        ids.map(id => ({ id, state: 'waiting' }) as never),
      );
    };
    return { calls, install };
  };

  it('the frame says what Nix is, the button is "Install Nix", the facts and the Then line stand on the page, and there is no tick box to go without it', async () => {
    const harness = stepHarness();
    const { calls, install } = standIn();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () => nixView([viaNix('tmux', 'required'), viaNix('git'), viaNix('chrome')])}
        install={install}
      />,
    );
    const said = harness.calls.findLast(call => call.kind === 'say');
    expect(said?.kind === 'say' ? said.words?.title : '').toBe('Ferretry needs Nix');
    expect(lastAct(harness.calls)?.label).toBe('Install Nix');
    const facts = view.container.querySelector('[data-tools-nix-facts]')?.textContent ?? '';
    expect(facts).toContain('/nix, for the whole computer');
    expect(facts).toContain('About 400 MB with the programs');
    expect(facts).toContain(folder.programs);
    // the list under it says what is installed: no second line for it; the page says what skipping costs
    expect(view.container.querySelector('[data-tools-nix-then]')).toBeNull();
    expect(view.container.querySelector('[data-tools-nix-skip]')?.textContent).toBe(
      'If you skip this, tmux stays missing and no ferret can start.',
    );
    expect(text()).not.toContain('Install tools with Nix');
    expect(calls).toEqual([]);
    await interact(() => lastAct(harness.calls)?.onClick());
    await wait(60);
    expect(calls).toEqual([{ ids: ['tmux', 'git', 'chrome'], password: undefined, way: 'nix', step: 'nix' }]);
  });

  it('when that first press is over and Nix is there, the programs follow by themselves: no password, no step', async () => {
    const harness = stepHarness();
    const { calls, install } = standIn();
    let pressed = false;
    const read = async (): Promise<ToolsView> =>
      pressed
        ? nixView([viaNix('tmux', 'required'), viaNix('git')], {
            nix: look({ there: true, prelude: [] }),
            job: job('finished', [{ id: 'tmux', state: 'waiting' }]),
          })
        : nixView([viaNix('tmux', 'required'), viaNix('git')]);
    view = await mount(<ToolsList step={harness.host} read={read} install={install} pollMs={100} />);
    await interact(() => lastAct(harness.calls)?.onClick());
    pressed = true;
    await wait(1_500);
    expect(calls.map(call => [call.ids, call.step])).toEqual([
      [['tmux', 'git'], 'nix'],
      [['tmux', 'git'], undefined],
    ]);
    expect(calls[1]?.password).toBeUndefined();
  });

  it('where Nix is there already the page says so with its folder, the press is the ordinary one', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () =>
          nixView([viaNix('tmux', 'required')], { nix: look({ there: true, prelude: [], version: '2.30.0' }) })
        }
        install={standIn().install}
      />,
    );
    expect(view.container.querySelector('[data-tools-nix-there]')?.textContent).toBe(
      'Nix 2.30.0 is already on this computer, in /nix. Your Nix settings stay as they are.',
    );
    expect(view.container.querySelector('[data-tools-nix-step]')).toBeNull();
    expect(lastAct(harness.calls)?.label).toBe('Install 1 tool');
  });

  it('Settings (no frame) keeps its box and has no Nix page', async () => {
    view = await mount(
      <ToolsList read={async () => nixView([viaNix('tmux', 'required'), viaNix('git')])} install={standIn().install} />,
    );
    await wait(60);
    expect(text()).toContain('Install tools with Nix');
    expect(view.container.querySelector('[data-tools-nix-step]')).toBeNull();
  });

  it('"Where it goes" says the folder of a program Nix gets and the system’s folders for the rest, behind one press', async () => {
    const harness = stepHarness();
    view = await mount(
      <ToolsList
        step={harness.host}
        read={async () =>
          nixView([viaNix('tmux', 'required'), tool({ id: 'git', from: { nix: 'nix', system: 'apt' } })], {
            nix: look({ there: true, prelude: [] }),
          })
        }
        install={standIn().install}
      />,
    );
    const where = view.container.querySelector('[data-tools-where]');
    expect(where?.tagName).toBe('DETAILS');
    expect(where?.textContent).toContain(`tmux: Ferretry’s own folder: ${folder.programs}`);
  });
});
