import { describe, expect, test } from 'bun:test';
import { interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { PullsClient } from '../../../app/lib/client.ts';
import { CiEndpoints } from '../../../contract/index.ts';

import { CiRunPage } from '../../../app/features/ci-run/ci-run-page.tsx';
import type { CiJobLog } from '../../../contract/job-log.ts';
import { failedRun, NOW, passingRun, runningRun } from '../../fixtures/ci-run-views.ts';

const JOB_LOG_ROUTE = CiEndpoints.jobLog.key;

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SCOPE = { project: PROJECT, repo: { owner: 'octo', name: 'hello' } };

const LOG: CiJobLog = {
  jobId: 0,
  truncated: true,
  endMissing: false,
  totalBytes: 5_000_000,
  steps: [
    { number: 1, name: 'Set up job', failed: false, text: 'Runner 2.1\nready' },
    { number: 2, name: 'Run tests', failed: true, text: 'bun test\nFAIL math\n##[error]exit code 1' },
  ],
};

const click = async (element: Element): Promise<void> => {
  await interact(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })));
};

const type = async (box: HTMLInputElement, words: string): Promise<void> => {
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('the log of a job', () => {
  test('reads the first red job’s log by itself, opens the failed step first with numbered lines, keeps the others shut', async () => {
    const calls: string[] = [];
    const client: PullsClient = {
      call: async <Answer,>(route: string, init?: { params?: Readonly<Record<string, string>> }): Promise<Answer> => {
        calls.push(`${route} ${init?.params?.jobId ?? ''}`);
        return (route === JOB_LOG_ROUTE ? { ...LOG, jobId: Number(init?.params?.jobId) } : failedRun()) as Answer;
      },
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    expect(calls.filter(call => call.startsWith(JOB_LOG_ROUTE))).toHaveLength(1);
    const steps = [...mounted.container.querySelectorAll('[data-ci-log-step]')];
    expect(steps.map(step => step.getAttribute('data-ci-log-step'))).toEqual(['2', '1']);
    expect(steps[0]?.querySelectorAll('[data-ci-log-line]').length).toBe(3);
    expect(steps[0]?.querySelector('[data-ci-log-line="3"]')?.textContent).toContain('##[error]exit code 1');
    expect(steps[1]?.querySelector('pre')).toBeNull();
    expect(mounted.container.textContent).toContain('only its end is shown');
  });

  test('a refused read says why and offers Try again', async () => {
    const client: PullsClient = {
      call: async <Answer,>(route: string): Promise<Answer> => {
        if (route === JOB_LOG_ROUTE) throw new Error('GitHub has no log for that job (it may have expired)');
        return failedRun() as Answer;
      },
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-failed-read]') !== null, 'failure', interact);
    expect(mounted.container.textContent).toContain('may have expired');
    expect(mounted.container.textContent).toContain('Try again');
  });

  const open = async (log: CiJobLog) => {
    const client: PullsClient = {
      call: async <Answer,>(route: string, init?: { params?: Readonly<Record<string, string>> }): Promise<Answer> =>
        (route === JOB_LOG_ROUTE ? { ...log, jobId: Number(init?.params?.jobId) } : failedRun()) as Answer,
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    return mounted;
  };

  test('a dense log mounts only the rows near the viewport, however many lines it has, the end first', async () => {
    const text = Array.from({ length: 100_000 }, (_, index) => `line ${index + 1}`).join('\n');
    const mounted = await open({
      ...LOG,
      truncated: false,
      steps: [{ number: 2, name: 'Run tests', failed: true, text }],
    });
    const rows = mounted.container.querySelectorAll('[data-ci-log-line]');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(200);
    expect(mounted.container.querySelectorAll('*').length).toBeLessThan(1000);
    expect(mounted.container.querySelector('[data-ci-log-line="100000"]')?.textContent).toContain('line 100000');
    expect(mounted.container.querySelector('[data-ci-log-line="1"]')).toBeNull();
    expect(mounted.container.querySelector('[data-ci-log-range]')?.textContent).toBe('Lines 80001–100000 of 100000');
    await press(mounted, 'Go to the start');
    expect(mounted.container.querySelector('[data-ci-log-line="1"]')).not.toBeNull();
    expect(range(mounted)).toBe('Lines 1–20000 of 100000');
  });

  const press = async (mounted: Awaited<ReturnType<typeof open>>, text: string): Promise<void> =>
    click(
      must(
        [...mounted.container.querySelectorAll('button')].find(each => (each.textContent ?? '').includes(text)),
        text,
      ),
    );
  const range = (mounted: Awaited<ReturnType<typeof open>>) =>
    mounted.container.querySelector('[data-ci-log-range]')?.textContent;

  test('a huge step is paged: Next, Previous and Go to the end reach every page and its last row', async () => {
    const count = 1_800_000;
    const text = [...Array.from({ length: count - 1 }, () => ''), '##[error]the final failure'].join('\n');
    const mounted = await open({
      ...LOG,
      truncated: false,
      steps: [{ number: 2, name: 'Run tests', failed: true, text }],
    });
    expect(range(mounted)).toBe('Lines 1780001–1800000 of 1800000');
    expect(mounted.container.querySelectorAll('[data-ci-log-line]').length).toBeLessThan(200);
    await press(mounted, 'Go to the start');
    expect(range(mounted)).toBe('Lines 1–20000 of 1800000');
    const previous = [...mounted.container.querySelectorAll('button')].find(each =>
      (each.textContent ?? '').includes('Previous page'),
    );
    expect((previous as HTMLButtonElement).disabled).toBe(true);
    await press(mounted, 'Next page');
    expect(range(mounted)).toBe('Lines 20001–40000 of 1800000');
    expect(mounted.container.querySelector('[data-ci-log-line="20001"]')).not.toBeNull();
    await press(mounted, 'Previous page');
    expect(range(mounted)).toBe('Lines 1–20000 of 1800000');
    await press(mounted, 'Go to the end');
    expect(range(mounted)).toBe('Lines 1780001–1800000 of 1800000');
    const last = must(mounted.container.querySelector(`[data-ci-log-line="${count}"]`), 'the last row');
    expect(last.textContent).toContain('the final failure');
    expect(mounted.container.querySelectorAll('[data-ci-log-line]').length).toBeLessThan(200);
    const next = [...mounted.container.querySelectorAll('button')].find(each =>
      (each.textContent ?? '').includes('Next page'),
    );
    expect((next as HTMLButtonElement).disabled).toBe(true);
  });

  test('a step of exactly one page, and one line over, page as they should', async () => {
    const lines = (count: number) => Array.from({ length: count }, (_, at) => `l${at + 1}`).join('\n');
    const one = await open({
      ...LOG,
      truncated: false,
      steps: [{ number: 2, name: 'Run tests', failed: true, text: lines(20_000) }],
    });
    expect(one.container.querySelector('[data-ci-log-range]')).toBeNull();
    expect(one.container.querySelector('[data-ci-log-line="20000"]')).not.toBeNull();
    const over = await open({
      ...LOG,
      truncated: false,
      steps: [{ number: 2, name: 'Run tests', failed: true, text: lines(20_001) }],
    });
    expect(range(over)).toBe('Lines 20001–20001 of 20001');
    await press(over, 'Previous page');
    expect(range(over)).toBe('Lines 1–20000 of 20001');
    await press(over, 'Next page');
    expect(over.container.querySelector('[data-ci-log-line="20001"]')?.textContent).toContain('l20001');
  });

  test('says when the END of a huge log was never read, apart from a cut front', async () => {
    const mounted = await open({ ...LOG, truncated: true, endMissing: true, totalBytes: 64 * 1024 * 1024 });
    const note = must(mounted.container.querySelector('[data-ci-log-cut]'), 'the note');
    expect(note.getAttribute('data-ci-log-cut')).toBe('end');
    expect(note.textContent).toContain('too large to read to its end');
    expect(note.textContent).toContain('64 MiB');
    expect(note.textContent).not.toContain('only its end is shown');
  });

  test('search stands at each line that holds the words, marks them, opens the step they are in, and goes round', async () => {
    const mounted = await open({
      ...LOG,
      truncated: false,
      steps: [
        { number: 1, name: 'Set up job', failed: false, text: 'Pump on\nquiet' },
        { number: 2, name: 'Run tests', failed: true, text: 'quiet\nthe pump leaks' },
      ],
    });
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-ci-log-search]'), 'search');
    const found = () => mounted.container.querySelector('[data-ci-log-found]')?.textContent;
    const here = () => [...mounted.container.querySelectorAll('[data-ci-log-here]')].map(row => row.textContent);
    await type(box, 'PUMP');
    expect(found()).toBe('2 lines');
    const enter = (shiftKey = false) =>
      interact(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, shiftKey })));
    await enter();
    // The failed step is the first one shown, so it is the first one searched.
    expect([found(), here()]).toEqual(['1 of 2 lines', ['2the pump leaks']]);
    expect(mounted.container.querySelector('[data-ci-log-here] mark')?.textContent).toBe('pump');
    expect(
      mounted.container.querySelector('[data-ci-log-step="1"] pre, [data-ci-log-step="1"] [data-ci-log-line]'),
    ).toBeNull();
    await enter();
    expect(found()).toBe('2 of 2 lines');
    expect(mounted.container.querySelector('[data-ci-log-step="1"] [data-ci-log-here]')?.textContent).toBe('1Pump on');
    await enter();
    expect(found()).toBe('1 of 2 lines');
    await enter(true);
    expect(found()).toBe('2 of 2 lines');
    await type(box, 'hose');
    expect(found()).toBe('No line has it');
    // Enter right behind the last letter, before the search has caught up with it.
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(box, 'leaks');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect([found(), here()]).toEqual(['1 of 1 line', ['2the pump leaks']]);
  });

  const drawn = async (run: ReturnType<typeof failedRun>) => {
    const asked: string[] = [];
    const client: PullsClient = {
      call: async <Answer,>(route: string, init?: { params?: Readonly<Record<string, string>> }): Promise<Answer> => {
        if (route !== JOB_LOG_ROUTE) return run as Answer;
        asked.push(init?.params?.jobId ?? '');
        return { ...LOG, jobId: Number(init?.params?.jobId) } as Answer;
      },
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-run-page]') !== null, 'the run', interact);
    return { mounted, asked };
  };

  test('a passed job’s log is read when a person opens the job, and nothing is read before', async () => {
    const { mounted, asked } = await drawn(passingRun());
    expect(asked).toEqual([]);
    const job = must(mounted.container.querySelector('[data-ci-job]'), 'a job');
    await click(must(job.querySelector('button[aria-expanded]'), 'its header'));
    await settleUntil(() => job.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    expect(asked).toEqual([must(job.getAttribute('data-ci-job'), 'id')]);
  });

  test('a job that still runs says when its log comes, and asks for none', async () => {
    const { mounted, asked } = await drawn(runningRun());
    expect(mounted.container.querySelector('[data-ci-log="not-yet"]')?.textContent).toContain('when the job has ended');
    expect(asked).toEqual([]);
  });

  test('of several red jobs only the first one’s log is read; another waits for its press', async () => {
    const run = failedRun();
    const { mounted, asked } = await drawn({
      ...run,
      jobs: run.jobs.map(job => ({ ...job, status: 'failed' as const })),
    });
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    expect(asked).toEqual([String(run.jobs[0]?.id)]);
    await press(mounted, 'Show log');
    await settleUntil(() => mounted.container.querySelectorAll('[data-ci-log-ready]').length === 2, 'both', interact);
    expect(asked).toEqual(run.jobs.slice(0, 2).map(job => String(job.id)));
  });
});
