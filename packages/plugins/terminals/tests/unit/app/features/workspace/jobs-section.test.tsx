import { afterEach, describe, expect, it } from 'bun:test';
import { interact, mount, must, WorkspaceInstances, WorkspaceInstancesProvider } from '@ferretry/app/testing';
import { JobsSection, jobAgeText, jobStateText } from '../../../../../app/features/workspace/jobs-section.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../../app/shell.ts';
import type { JobView } from '../../../../../contract/index.ts';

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
      },
      {
        key: 'terminals.processes:bbbbbbbbbbb2',
        panel: 'terminals.processes',
        label: 'old',
        opener: 'You',
        state: 'ended',
        inUse: false,
      },
    ]);
  });

  it('should draw nothing when the ferret has no jobs', async () => {
    const view = await mount(<JobsSection client={client([])} pollMs={60_000} scope={scope} />);
    mounted.push(view);
    await settle();
    expect(view.container.innerHTML).toBe('');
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
