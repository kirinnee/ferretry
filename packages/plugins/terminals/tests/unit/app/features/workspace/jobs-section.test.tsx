import { afterEach, describe, expect, it } from 'bun:test';
import { writeAskBeforeClosing } from '@ferretry/app';
import {
  ensureDom,
  interact,
  mount,
  must,
  WorkspaceInstances,
  WorkspaceInstancesProvider,
} from '@ferretry/app/testing';
import {
  JobsSection,
  jobAgeText,
  jobStateText,
  jobStopAsk,
  jobStoppedText,
} from '../../../../../app/features/workspace/jobs-section.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../../app/shell.ts';
import type { JobView } from '../../../../../contract/index.ts';

ensureDom();

const scope = daemonSessionScope(daemonConnection('jobs-daemon'), 'agent-session');
const job = (over: Partial<JobView>): JobView => ({
  id: 'aaaaaaaaaaa1',
  sessionId: 'agent-session',
  name: 'build',
  command: 'bun test',
  cwd: '/work',
  state: 'running',
  startedAt: '2026-11-16T00:00:00.000Z' as never,
  startedBy: { by: 'person' },
  outputBytes: 0,
  attachments: 0,
  ...over,
});
const NOW = Date.parse('2026-11-16T00:05:00.000Z');

describe('job words', () => {
  it('should say how a job ended, with the signal, and how old it is', () => {
    expect(jobStateText(job({}))).toBe('running');
    expect(jobStateText(job({ state: 'exited', exitCode: 0 }))).toBe('exit 0');
    expect(jobStateText(job({ state: 'exited', exitCode: 143, signal: 'TERM' }))).toBe('exit 143 (TERM)');
    expect(jobStateText(job({ state: 'lost' }))).toBe('lost');
    expect(jobAgeText(job({}), NOW)).toBe('5m');
  });

  it('should name who stopped a job, in plain words, only when someone did', () => {
    expect(jobStoppedText(job({}))).toBeUndefined();
    expect(jobStoppedText(job({ stoppedBy: { by: 'owner' } }))).toBe('stopped by you');
    expect(jobStoppedText(job({ stoppedBy: { by: 'ferret', sessionId: 'agent-session' } }))).toBe(
      'stopped by its ferret',
    );
    expect(jobStoppedText(job({ stoppedBy: { by: 'warden' } }))).toBe('stopped by the Warden');
  });
});

describe('the background jobs section', () => {
  const mounted: { unmount: () => Promise<void> }[] = [];
  afterEach(async () => {
    for (const view of mounted.splice(0)) await view.unmount();
  });

  const client = (jobs: JobView[]): { call: <Answer>(route: string) => Promise<Answer> } => ({
    call: async <Answer,>(route: string): Promise<Answer> => {
      if (route.endsWith('/output'))
        return { text: 'line one\nline two\n', next: 18, size: 18, job: jobs[0], ended: true, detach: false } as Answer;
      return {
        sessionId: 'agent-session',
        jobs,
        limits: { runningPerFerret: 8, runningGlobal: 48, running: 1, retentionDays: 7, retainedFinishedPerFerret: 50 },
      } as Answer;
    },
  });
  const settle = async () =>
    await interact(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });

  it('should list each job with its name, state, age and command, and open its log on a press', async () => {
    const view = await mount(
      <JobsSection
        client={client([job({}), job({ id: 'bbbbbbbbbbb2', name: 'old', state: 'exited', exitCode: 1 })])}
        now={() => NOW}
        pollMs={60_000}
        scope={scope}
      />,
    );
    mounted.push(view);
    await settle();

    const rows = [...view.container.querySelectorAll('[data-job]')];
    expect(rows.map(row => row.getAttribute('data-state'))).toEqual(['running', 'exited']);
    expect(view.container.textContent).toContain('Background jobs');
    expect(view.container.textContent).toContain('exit 1');
    expect(view.container.textContent).toContain('bun test');

    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-job] button'), 'a job row').click(),
    );
    await settle();
    expect(must(view.container.querySelector('[data-job-log]'), 'the log').textContent).toContain('line two');
  });

  it('should register an opened job as a tab with its opener, ended state and in-use fact', async () => {
    const store = new WorkspaceInstances();
    const view = await mount(
      <WorkspaceInstancesProvider store={store}>
        <JobsSection
          client={client([
            job({ startedBy: { by: 'agent', sessionId: 's1' } }),
            job({ id: 'bbbbbbbbbbb2', name: 'old', state: 'exited', exitCode: 1 }),
          ])}
          now={() => NOW}
          pollMs={60_000}
          scope={scope}
        />
      </WorkspaceInstancesProvider>,
    );
    mounted.push(view);
    await settle();
    for (const row of view.container.querySelectorAll<HTMLButtonElement>('[data-job] button')) {
      await interact(() => row.click());
      await settle();
    }

    expect(store.list()).toEqual([
      {
        key: 'terminals.processes:aaaaaaaaaaa1',
        panel: 'terminals.processes',
        label: 'build',
        opener: 'A ferret',
        state: 'running',
        inUse: true,
        status: 'working',
        glyph: 'job',
      },
      {
        key: 'terminals.processes:bbbbbbbbbbb2',
        panel: 'terminals.processes',
        label: 'old',
        opener: 'You',
        state: 'ended',
        inUse: false,
        status: 'idle',
        glyph: 'job',
      },
    ]);
  });

  it('should draw nothing when the ferret has no jobs', async () => {
    const view = await mount(<JobsSection client={client([])} pollMs={60_000} scope={scope} />);
    mounted.push(view);
    await settle();
    expect(view.container.innerHTML).toBe('');
  });

  it('should stop a running job from its Stop button and then show "stopped by you"; an ended job has no Stop', async () => {
    const calls: { route: string; params?: unknown }[] = [];
    let jobs = [job({}), job({ id: 'bbbbbbbbbbb2', name: 'old', state: 'exited', exitCode: 1 })];
    const stopping = {
      call: async <Answer,>(route: string, options?: { params?: unknown }): Promise<Answer> => {
        calls.push({ route, params: options?.params });
        if (route.includes('/stop')) {
          const stopped = job({ state: 'exited', exitCode: 143, signal: 'TERM', stoppedBy: { by: 'owner' } });
          jobs = [stopped, jobs[1] as JobView];
          return stopped as Answer;
        }
        return {
          sessionId: 'agent-session',
          jobs,
          limits: {
            runningPerFerret: 8,
            runningGlobal: 48,
            running: 1,
            retentionDays: 7,
            retainedFinishedPerFerret: 50,
          },
        } as Answer;
      },
    };
    const view = await mount(<JobsSection client={stopping} now={() => NOW} pollMs={60_000} scope={scope} />);
    mounted.push(view);
    await settle();

    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>('.fy-proc-job__stop')];
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['Stop job build']);

    await interact(() => must(buttons[0], 'the Stop button').click());
    await settle();

    const stop = calls.find(call => call.route.includes('/stop'));
    expect(stop?.params).toEqual({ ferretId: 'agent-session', jobId: 'aaaaaaaaaaa1' });
    expect(view.container.textContent).toContain('exit 143 (TERM) · stopped by you');
    expect(view.container.querySelector('.fy-proc-job__stop')).toBeNull();
  });

  it('should say so when a stop is refused, and keep the job on screen', async () => {
    const refusing = {
      call: async <Answer,>(route: string): Promise<Answer> => {
        if (route.includes('/stop')) throw new Error('could not stop job build: 401 still running after SIGKILL');
        return {
          sessionId: 'agent-session',
          jobs: [job({})],
          limits: {
            runningPerFerret: 8,
            runningGlobal: 48,
            running: 1,
            retentionDays: 7,
            retainedFinishedPerFerret: 50,
          },
        } as Answer;
      },
    };
    const view = await mount(<JobsSection client={refusing} now={() => NOW} pollMs={60_000} scope={scope} />);
    mounted.push(view);
    await settle();

    await interact(() => must(view.container.querySelector<HTMLButtonElement>('.fy-proc-job__stop'), 'Stop').click());
    await settle();

    expect(view.container.textContent).toContain('Could not stop the job — could not stop job build');
    expect(view.container.querySelector('[data-job]')?.getAttribute('data-state')).toBe('running');
  });
});

describe('job ages and failures', () => {
  it('should count an age in hours and days', () => {
    expect(jobAgeText(job({}), NOW + 3 * 3_600_000)).toBe('3h');
    expect(jobAgeText(job({}), NOW + 4 * 86_400_000)).toBe('4d');
  });

  it('should keep the last answer and say so when the list can no longer be read, and say when a log cannot be read', async () => {
    const mounted: { unmount: () => Promise<void> }[] = [];
    let failList = false;
    const flaky = {
      call: async <Answer,>(route: string): Promise<Answer> => {
        if (route.endsWith('/output')) throw new Error('log gone');
        if (failList) throw new Error('daemon away');
        return {
          sessionId: 'agent-session',
          jobs: [job({})],
          limits: {
            runningPerFerret: 8,
            runningGlobal: 48,
            running: 1,
            retentionDays: 7,
            retainedFinishedPerFerret: 50,
          },
        } as Answer;
      },
    };
    const view = await mount(<JobsSection client={flaky} now={() => NOW} pollMs={5} scope={scope} />);
    mounted.push(view);
    const settle = async () =>
      await interact(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
    await settle();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-job] button'), 'a job row').click(),
    );
    await settle();
    expect(view.container.textContent).toContain('Could not read the log — log gone');
    // The refusal ends the wait: no background load is held for a log that will not come.
    expect(view.container.querySelector('[data-job-log] [data-loading="background"]')).toBeNull();
    failList = true;
    await settle();
    expect(view.container.textContent).toContain('Showing the last answer — daemon away');
    expect(view.container.textContent).toContain('bun test');
    await view.unmount();
  });
});

describe('stopping a job', () => {
  const mounted: { unmount: () => Promise<void> }[] = [];
  afterEach(async () => {
    for (const view of mounted.splice(0)) await view.unmount();
    globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
    writeAskBeforeClosing('on');
    globalThis.localStorage?.removeItem('fy:app:ask-before-closing');
  });
  const settle = async () =>
    await interact(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  const STOP = 'POST /v1/ferrets/:ferretId/jobs/:jobId/stop';

  const open = async (one: JobView) => {
    const calls: { route: string; jobId: unknown }[] = [];
    let current = one;
    const client = {
      call: async <Answer,>(route: string, init?: { params?: Record<string, string> }): Promise<Answer> => {
        calls.push({ route, jobId: init?.params?.jobId });
        if (route === STOP) {
          current = { ...current, state: 'exited', exitCode: 143, signal: 'TERM' };
          return current as Answer;
        }
        return {
          sessionId: 'agent-session',
          jobs: [current],
          limits: {
            runningPerFerret: 8,
            runningGlobal: 48,
            running: 1,
            retentionDays: 7,
            retainedFinishedPerFerret: 50,
          },
        } as Answer;
      },
    };
    const view = await mount(<JobsSection client={client} now={() => NOW} pollMs={60_000} scope={scope} />);
    mounted.push(view);
    await settle();
    return { view, stops: () => calls.filter(call => call.route === STOP) };
  };
  const press = async (selector: string) => {
    await interact(() => must(document.body.querySelector<HTMLButtonElement>(selector), `a ${selector}`).click());
    await settle();
  };
  const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');

  it('should stop a job nobody is using at once, with no dialog, and show it ended', async () => {
    const { view, stops } = await open(job({}));
    await press('[data-job-stop]');
    expect(dialog()).toBeNull();
    expect(stops()).toEqual([{ route: STOP, jobId: 'aaaaaaaaaaa1' }]);
    expect(view.container.textContent).toContain('exit 143 (TERM)');
    expect(view.container.querySelector('[data-job-stop]')).toBeNull();
  });

  it('should ask once when a ferret is waiting on the job; Keep it stops nothing', async () => {
    const { stops } = await open(job({ attachments: 1 }));
    await press('[data-job-stop]');
    expect(dialog()?.textContent).toContain('A ferret is waiting on this job. Stopping it ends its command.');
    expect(dialog()?.textContent).toContain('Stop build?');
    await press('[data-close-ask-keep]');
    expect(dialog()).toBeNull();
    expect(stops()).toEqual([]);
  });

  it('should call the stop route exactly once when the person confirms, for a job a ferret started', async () => {
    const { stops } = await open(job({ startedBy: { by: 'agent', sessionId: 'agent-session' } }));
    await press('[data-job-stop]');
    expect(dialog()?.textContent).toContain('A ferret started this job.');
    expect(document.body.querySelector('[data-close-ask-close]')?.textContent).toBe('Stop');
    await press('[data-close-ask-close]');
    expect(stops()).toHaveLength(1);
  });

  it('should stop without a dialog when the device setting is off', async () => {
    writeAskBeforeClosing('off');
    const { stops } = await open(job({ attachments: 2 }));
    await press('[data-job-stop]');
    expect(dialog()).toBeNull();
    expect(stops()).toHaveLength(1);
  });

  it('should offer no Stop on a job that already ended, and ask about none', () => {
    expect(jobStopAsk(job({ state: 'exited', exitCode: 0, attachments: 1 }))).toBeUndefined();
    expect(jobStopAsk(job({ state: 'lost' }))).toBeUndefined();
    expect(jobStopAsk(job({}))).toBeUndefined();
  });
});
