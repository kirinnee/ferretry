/**
 * "BRING YOUR SETUP OVER?": the one first-run page for what a person already has. It is shown only when there is something
 * to ask, defaults to Bring everything, opens the checklist inline under Choose, and runs the import on Next (the page's
 * registered save), once per tool. Mounted over a scripted machine, under the step test host.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { DaemonReach } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import { YourSetup } from '../../../../../app/features/import-kit/your-setup-page.tsx';
import type { LiveRuntimesClient } from '../../../../../app/lib/client.ts';
import type { SetupScan } from '../../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../../../support/dom.ts';
import { type Call, CHANGE_ID, machine, scripted, stagedFrom } from '../fleet/account-support.ts';
import { CLAUDE_FULL, CODEX_FULL, scanOf, UPDATE_OK } from '../import-wizard/scans.ts';

const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;
const SENTENCES =
  'Runtimes: claude-code-default. Written by the parts that own them: mcp/notes.yaml, skills/review.yaml.';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const view of mounted.splice(0)) await view.unmount();
});

const routes = (scan: SetupScan, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  'GET /v1/runtimes/setup/scan': scan,
  'GET /v1/claude-code/update': UPDATE_OK('2.1.0'),
  'GET /v1/codex/update': UPDATE_OK('0.9.0'),
  'GET /v1/runtimes/machine': machine(),
  'POST /v1/runtimes/proposals': (call: Call) => ({
    ...stagedFrom(call),
    preview: { kind: 'executor', executor: 'setup', description: 'Import.' },
  }),
  [APPLY]: { outcome: 'executed', executor: 'setup', summary: SENTENCES },
  ...extra,
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

/** The step host as the shell hands it, recording what the page told it (Runtimes cannot import Onboarding's own test host). */
interface FakeStep {
  readonly host: StepHost;
  readonly calls: readonly string[];
  readonly decision: 'shown' | 'passed-over' | 'undecided';
  readonly hasCommit: boolean;
  runCommit(): Promise<void>;
}
const fakeStep = (picked?: readonly string[]): FakeStep => {
  const calls: string[] = [];
  let commit: (() => Promise<void>) | null = null;
  const host = {
    phase: 'daemon',
    appliesTo: [],
    segment: {},
    picked,
    remember: () => undefined,
    ready: () => void calls.push('ready'),
    skip: () => void calls.push('skip'),
    notNeeded: () => void calls.push('notNeeded'),
    done: () => void calls.push('done'),
    busy: () => undefined,
    commit: (save: (() => Promise<void>) | null) => {
      commit = save;
      calls.push('commit');
    },
    next: () => undefined,
    back: () => undefined,
  } as StepHost;
  return {
    host,
    calls,
    get decision() {
      return calls.includes('ready') ? 'shown' : calls.includes('notNeeded') ? 'passed-over' : 'undecided';
    },
    get hasCommit() {
      return commit !== null;
    },
    runCommit: async () => {
      await commit?.();
    },
  };
};

/** A paired machine to copy from: it answers its own machine view, and `runtimes` says whether it has any. */
const reachOf = (name: string, runtimes: boolean): DaemonReach =>
  ({
    daemon: `fy_daemon_${name}`,
    machine: name,
    online: true,
    locked: false,
    client: scripted({ 'GET /v1/runtimes/machine': machine({ name, setUp: runtimes }) }),
  }) as unknown as DaemonReach;

const open = async (
  table: Record<string, unknown>,
  options: { picked?: readonly string[]; reaches?: readonly DaemonReach[]; offerCopy?: boolean } = {},
  calls: Call[] = [],
): Promise<{ readonly root: HTMLElement; readonly harness: FakeStep; readonly calls: Call[] }> => {
  const harness = fakeStep(options.picked);
  const client = scripted(table, calls) as unknown as LiveRuntimesClient;
  const view = await mount(
    <YourSetup
      client={client}
      machineName="studio-mac"
      hasSetup={false}
      step={harness.host}
      reaches={options.reaches ?? []}
      {...(options.offerCopy === undefined ? {} : { offerCopy: options.offerCopy })}
    />,
  );
  mounted.push(view);
  await settle();
  return { root: view.container, harness, calls };
};

const imports = (calls: readonly Call[]): readonly Call[] =>
  calls.filter(call => call.route === 'POST /v1/runtimes/proposals');
const changeOf = (call: Call | undefined): { include?: string[]; skip?: string[]; names?: Record<string, string> } =>
  ((call?.body as { change?: Record<string, unknown> } | undefined)?.change ?? {}) as never;

const choose = async (
  root: HTMLElement,
  harnessKey: string,
  mode: 'everything' | 'choose' | 'fresh',
): Promise<void> => {
  const radio = must(
    root.querySelector<HTMLInputElement>(`[data-your-setup-tool="${harnessKey}"] input[value="${mode}"]`),
    `the ${mode} row of ${harnessKey}`,
  );
  await interact(() => radio.click());
  await settle();
};

describe('when the page is shown', () => {
  it('passes itself over when nothing was found to bring and no machine has runtimes', async () => {
    const { harness, root } = await open(routes(scanOf({ claude: { instructions: undefined, settings: undefined } })));
    expect(harness.decision).toBe('passed-over');
    expect(root.querySelector('[data-your-setup]')).toBeNull();
  });

  it('is shown when a ticked tool has something to bring', async () => {
    const { harness, root } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    expect(harness.decision).toBe('shown');
    expect(root.querySelector('[data-your-setup-tool="claude-code"]')).not.toBeNull();
  });

  it('leaves a tool that was not ticked on "Which AI tools" alone, even though it has things to bring', async () => {
    const { root, harness } = await open(routes(scanOf({ claude: CLAUDE_FULL, codex: CODEX_FULL })), {
      picked: ['codex'],
    });
    expect(harness.decision).toBe('shown');
    expect(root.querySelector('[data-your-setup-tool="claude-code"]')).toBeNull();
    expect(root.querySelector('[data-your-setup-tool="codex"]')).not.toBeNull();
  });

  it('shows one choice list per tool, each headed by its name, when two tools have something to bring', async () => {
    const { root } = await open(routes(scanOf({ claude: CLAUDE_FULL, codex: CODEX_FULL })));
    expect(root.querySelectorAll('[data-your-setup-tool]')).toHaveLength(2);
    expect([...root.querySelectorAll('[data-your-setup-tool] h3')].map(heading => heading.textContent)).toEqual([
      'Claude Code',
      'Codex',
    ]);
  });

  it('offers "Copy from <machine>" first, and only when a paired machine has runtimes', async () => {
    const withRuntimes = await open(routes(scanOf({ claude: CLAUDE_FULL })), {
      reaches: [reachOf('desk-pc', true)],
      offerCopy: true,
    });
    expect(withRuntimes.root.querySelector('[data-your-setup-copy]')?.textContent).toContain('Copy from desk-pc');
    expect(
      withRuntimes.root.querySelector('[data-your-setup]')?.firstElementChild?.hasAttribute('data-your-setup-copy'),
    ).toBe(true);
    const empty = await open(routes(scanOf({ claude: CLAUDE_FULL })), {
      reaches: [reachOf('desk-pc', false)],
      offerCopy: true,
    });
    expect(empty.root.querySelector('[data-your-setup-copy]')).toBeNull();
    const alone = await open(routes(scanOf({ claude: CLAUDE_FULL })), { offerCopy: true });
    expect(alone.root.querySelector('[data-your-setup-copy]')).toBeNull();
  });

  it('says that a copy comes later, and offers none, where a machine to copy from would have stood', async () => {
    const { root } = await open(routes(scanOf({ claude: CLAUDE_FULL })), { reaches: [reachOf('desk-pc', true)] });
    expect(root.querySelector('[data-your-setup-copy]')).toBeNull();
    expect(root.textContent).not.toContain('Copy from');
    expect(root.querySelector('[data-your-setup-copy-later]')?.textContent).toBe(
      'Copying a setup from another computer comes later. Sign in on this computer instead.',
    );
    const alone = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    expect(alone.root.querySelector('[data-your-setup-copy-later]')).toBeNull();
  });

  it('passes itself over when another machine has runtimes but nothing was found and no copy is offered', async () => {
    const { harness, root } = await open(routes(scanOf({ claude: { instructions: undefined, settings: undefined } })), {
      reaches: [reachOf('desk-pc', true)],
    });
    expect(harness.decision).toBe('passed-over');
    expect(root.querySelector('[data-your-setup]')).toBeNull();
  });

  it('is shown for a machine to copy from even when the scan found nothing', async () => {
    const { harness, root } = await open(routes(scanOf({ claude: { instructions: undefined, settings: undefined } })), {
      reaches: [reachOf('desk-pc', true)],
      offerCopy: true,
    });
    expect(harness.decision).toBe('shown');
    expect(root.querySelector('[data-your-setup-copy]')).not.toBeNull();
    expect(root.querySelector('[data-your-setup-tool]')).toBeNull();
  });
});

describe('the choice', () => {
  it('opens on Bring everything found, naming what that brings, and the page draws no button of its own', async () => {
    const { root } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    expect(root.querySelector<HTMLInputElement>('input[value="everything"]')?.checked).toBe(true);
    expect(root.querySelector('[data-your-setup-tool] [role="radiogroup"]')).not.toBeNull();
    const row = root.querySelector('[data-your-setup-tool]')?.textContent ?? '';
    expect(row).toContain('Bring everything found');
    expect(row).toContain('7 settings, 2 MCP servers, 2 skills, CLAUDE.md');
    expect(root.querySelectorAll('button')).toHaveLength(0);
    expect(root.querySelector('[data-your-setup-conversations]')?.textContent).toBe(
      'Past conversations stay where they are and show in History.',
    );
  });

  it('says what stays behind before Next brings everything: beside that choice, in the list under Choose, and not for Start fresh', async () => {
    const { root } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    const beside = '[data-your-setup-left-behind="claude-code"]';
    expect(root.querySelector(beside)?.textContent).toContain('Not brought over: Hooks (3)');
    await choose(root, 'claude-code', 'choose');
    expect(root.querySelector(beside)).toBeNull();
    expect(root.querySelector('[data-found-list] [data-found-fixed="left-behind"]')?.textContent).toContain(
      'Hooks (3)',
    );
    await choose(root, 'claude-code', 'fresh');
    expect(root.querySelector('[data-found-fixed="left-behind"]')).toBeNull();
  });

  it('Choose opens the checklist inline, every item ticked, and Bring everything closes it again', async () => {
    const { root } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    expect(root.querySelector('[data-found-list]')).toBeNull();
    await choose(root, 'claude-code', 'choose');
    expect(root.querySelector('[data-found-list="claude-code"]')).not.toBeNull();
    const boxes = [...root.querySelectorAll<HTMLInputElement>('[data-found-list] input[type="checkbox"]')];
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.filter(box => box.disabled || box.checked)).toHaveLength(boxes.length);
    await choose(root, 'claude-code', 'everything');
    expect(root.querySelector('[data-found-list]')).toBeNull();
  });
});

describe('Next runs the import', () => {
  it('Bring everything sends one setup.import for the tool with nothing left out, after Next only', async () => {
    const { harness, calls } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    expect(harness.hasCommit).toBe(true);
    expect(imports(calls)).toHaveLength(0);
    await interact(() => harness.runCommit());
    const change = changeOf(imports(calls)[0]);
    expect(change.include).toEqual(['claude-code']);
    expect(change.skip).toBeUndefined();
    expect(change.names).toEqual({ 'claude-code': 'claude-code-default' });
  });

  it('Choose sends only what is ticked: an unticked item goes in skip', async () => {
    const { root, harness, calls } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    await choose(root, 'claude-code', 'choose');
    const issues = must(
      root.querySelector<HTMLElement>('[data-found-item="claude-code:mcp:issues"] input'),
      'the issues server',
    );
    await interact(() => issues.click());
    await settle();
    await interact(() => harness.runCommit());
    expect(imports(calls)).toHaveLength(1);
    expect(changeOf(imports(calls)[0]).skip).toEqual(['claude-code:mcp:issues']);
  });

  it('Start fresh registers no save, so Next imports nothing', async () => {
    const { root, harness, calls } = await open(routes(scanOf({ claude: CLAUDE_FULL })));
    await choose(root, 'claude-code', 'fresh');
    await interact(() => harness.runCommit());
    expect(imports(calls)).toHaveLength(0);
    expect(harness.calls.at(-1)).toBe('commit');
    expect(harness.hasCommit).toBe(false);
  });

  it('imports each tool once: a second Next after it landed sends nothing again', async () => {
    const { harness, calls } = await open(routes(scanOf({ claude: CLAUDE_FULL, codex: CODEX_FULL })));
    await interact(() => harness.runCommit());
    expect(imports(calls)).toHaveLength(2);
    await interact(() => harness.runCommit());
    expect(imports(calls)).toHaveLength(2);
  });

  it('a refused import keeps the page and says so, and the retry sends only what did not land', async () => {
    let refuse = true;
    const { harness, root, calls } = await open(
      routes(scanOf({ claude: CLAUDE_FULL, codex: CODEX_FULL }), {
        'POST /v1/runtimes/proposals': (call: Call) => {
          const change = changeOf(call);
          if (refuse && change.include?.[0] === 'codex') throw new Error('The machine refused the import.');
          return { ...stagedFrom(call), preview: { kind: 'executor', executor: 'setup', description: 'Import.' } };
        },
      }),
    );
    await expect(interact(() => harness.runCommit())).rejects.toThrow();
    await settle();
    expect(root.querySelector('[data-import-refusal]')).not.toBeNull();
    refuse = false;
    const before = imports(calls).length;
    await interact(() => harness.runCommit());
    const sent = imports(calls)
      .slice(before)
      .map(call => changeOf(call).include?.[0]);
    expect(sent).toEqual(['codex']);
  });
});

describe('a scan that needs the person first', () => {
  it('asks for the OK and shows one button; the page answers once the scan is read', async () => {
    const { root, harness } = await open(
      routes(scanOf({ claude: CLAUDE_FULL }), {
        'GET /v1/runtimes/setup/scan': () => {
          throw Object.assign(new Error('unlock'), { code: 'unlock_required', status: 401 });
        },
      }),
    );
    expect(harness.decision).toBe('shown');
    expect(root.querySelectorAll('button')).toHaveLength(1);
  });
});
