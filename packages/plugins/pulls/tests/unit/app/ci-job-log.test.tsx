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
    { number: 3, name: 'Unit tests', failed: true, text: 'bun test\nFAIL math\n##[error]exit code 1' },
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
  test('reads the first red job’s log by itself, opens the failed step under its own row with numbered lines, keeps the others shut', async () => {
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
    // One list: the job's four steps in the order they ran, each once, with its bar; the log is inside its step's row.
    const rows = [...mounted.container.querySelectorAll('[data-ci-step]')];
    expect(rows.map(row => row.getAttribute('data-ci-step'))).toEqual(['1', '2', '3', '4']);
    expect(mounted.container.querySelectorAll('ol')).toHaveLength(1);
    const failed = must(rows[2], 'the failed step');
    expect(failed.querySelectorAll('[data-ci-log-line]').length).toBe(3);
    expect(failed.querySelector('[data-ci-log-line="3"]')?.textContent).toContain('##[error]exit code 1');
    expect(failed.querySelector('[data-ci-duration]')?.textContent).toBe('1m 32s');
    expect(mounted.container.querySelectorAll('[data-ci-log-step]')).toHaveLength(1);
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
      steps: [{ number: 3, name: 'Unit tests', failed: true, text }],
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
      steps: [{ number: 3, name: 'Unit tests', failed: true, text }],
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
      steps: [{ number: 3, name: 'Unit tests', failed: true, text: lines(20_000) }],
    });
    expect(one.container.querySelector('[data-ci-log-range]')).toBeNull();
    expect(one.container.querySelector('[data-ci-log-line="20000"]')).not.toBeNull();
    const over = await open({
      ...LOG,
      truncated: false,
      steps: [{ number: 3, name: 'Unit tests', failed: true, text: lines(20_001) }],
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
        { number: 3, name: 'Unit tests', failed: true, text: 'quiet\nthe pump leaks' },
      ],
    });
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-ci-log-search]'), 'search');
    const found = () => mounted.container.querySelector('[data-ci-log-found]')?.textContent;
    const here = () => [...mounted.container.querySelectorAll('[data-ci-log-here]')].map(row => row.textContent);
    await type(box, 'PUMP');
    expect(found()).toBe('2 lines');
    const enter = (shiftKey = false) =>
      interact(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, shiftKey })));
    expect(mounted.container.querySelector('[data-ci-step="1"] [data-ci-log-line]')).toBeNull();
    await enter();
    // It goes through the list as it stands on the page, and opens the row it stands in.
    expect([found(), here()]).toEqual(['1 of 2 lines', ['1Pump on']]);
    expect(mounted.container.querySelector('[data-ci-log-here] mark')?.textContent).toBe('Pump');
    expect(mounted.container.querySelector('[data-ci-step="1"] [data-ci-log-here]')?.textContent).toBe('1Pump on');
    await enter();
    expect([found(), here()]).toEqual(['2 of 2 lines', ['2the pump leaks']]);
    // Folded by hand, it opens again when the search comes back to it.
    await click(row(mounted, 1));
    expect(mounted.container.querySelector('[data-ci-step="1"] [data-ci-log-line]')).toBeNull();
    await enter();
    expect(mounted.container.querySelector('[data-ci-step="1"] [data-ci-log-here]')?.textContent).toBe('1Pump on');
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

  /** The head of a step's row: the button that folds its log. */
  const row = (mounted: { readonly container: Element }, number: number): Element =>
    must(mounted.container.querySelector(`[data-ci-step="${String(number)}"] button[aria-expanded]`), `step ${number}`);
  const lines = (mounted: { readonly container: Element }, number: number): readonly (string | null)[] =>
    [...mounted.container.querySelectorAll(`[data-ci-step="${String(number)}"] [data-ci-log-line]`)].map(
      each => each.textContent,
    );

  test('a press on a step folds its log open under it and shut again; a step without lines has no button; Copy stands beside', async () => {
    const mounted = await open(LOG);
    expect(lines(mounted, 1)).toEqual([]);
    await click(row(mounted, 1));
    expect([row(mounted, 1).getAttribute('aria-expanded'), lines(mounted, 1)]).toEqual([
      'true',
      ['1Runner 2.1', '2ready'],
    ]);
    await click(row(mounted, 1));
    expect([row(mounted, 1).getAttribute('aria-expanded'), lines(mounted, 1)]).toEqual(['false', []]);
    // Install wrote nothing and Upload coverage never ran: their rows stand, with nothing to press.
    for (const number of [2, 4])
      expect(mounted.container.querySelectorAll(`[data-ci-step="${String(number)}"] button`)).toHaveLength(0);
    const copy = must(
      mounted.container.querySelector('[aria-label="Copy the log of Unit tests in test (ubuntu)"]'),
      'copy',
    );
    expect(row(mounted, 3).contains(copy)).toBe(false);
    expect(copy.querySelector('button')).toBeNull();
    expect(copy.className).toContain('min-h-[44px]');
    expect(mounted.container.querySelector('[aria-label="Copy the whole log of test (ubuntu)"]')).not.toBeNull();
  });

  test('with no failed step the last one that wrote something is open, and no other', async () => {
    const mounted = await open({
      ...LOG,
      steps: [
        { number: 1, name: 'Set up job', failed: false, text: 'ready' },
        { number: 2, name: 'Install', failed: false, text: 'installed' },
        { number: 3, name: 'Unit tests', failed: false, text: '' },
      ],
    });
    expect([1, 2, 3].map(number => lines(mounted, number))).toEqual([[], ['1installed'], []]);
  });

  test('steps that share one log keep a row each; it opens once, under the last of them, and says whose it is', async () => {
    const shared = { failed: false, text: 'bye' };
    const cases: readonly (readonly [CiJobLog['steps'][number], string])[] = [
      [
        { ...shared, number: 1, numbers: [1, 2], name: 'Set up job + Install' },
        'One log for these 2 steps: Set up job, Install',
      ],
      // An older daemon tells one number only.
      [{ ...shared, number: 2, name: 'Install + Set up job' }, 'One log for these steps: Install, Set up job'],
    ];
    for (const [part, note] of cases) {
      const mounted = await open({ ...LOG, steps: [part, must(LOG.steps[1], 'the failed step')] });
      await click(row(mounted, part.numbers === undefined ? 2 : 1));
      expect([lines(mounted, 1), lines(mounted, 2)]).toEqual([[], ['1bye']]);
      expect(mounted.container.querySelector('[data-ci-step="2"] [data-ci-log-shared]')?.textContent).toBe(note);
      expect(mounted.container.querySelectorAll('[data-ci-log-shared]')).toHaveLength(1);
      if (part.numbers === undefined) continue;
      expect([1, 2].map(number => row(mounted, number).getAttribute('aria-expanded'))).toEqual(['true', 'true']);
      await click(row(mounted, 2));
      expect([1, 2].map(number => row(mounted, number).getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    }
  });

  test('a part of the log that is no step’s has a row without a bar, behind the steps', async () => {
    const mounted = await open({
      ...LOG,
      steps: [
        { name: 'Log', failed: false, text: 'hello' },
        { name: 'Run the pump', failed: true, text: '##[error]no water' },
      ],
    });
    const rows = [...mounted.container.querySelectorAll('ol > li')];
    expect(rows.map(each => each.getAttribute('data-ci-step'))).toEqual(['1', '2', '3', '4', null, null]);
    expect(rows[4]?.textContent).toContain('Log');
    expect(rows[4]?.querySelector('[data-ci-duration]')).toBeNull();
    // No step says that it failed, so the part with the error is open and says so.
    expect(rows[5]?.textContent).toContain('error in its log');
    expect(rows[5]?.querySelector('[data-ci-log-line="1"]')?.textContent).toContain('no water');
    expect(rows[4]?.querySelector('[data-ci-log-line]')).toBeNull();
  });

  test('a failed step, a step with an open log and one a search finds are drawn past the first page', async () => {
    const run = failedRun();
    const red = must(run.jobs[1], 'the red job');
    const model = must(red.steps[0], 'a step');
    const steps = Array.from({ length: 90 }, (_, at) => ({
      ...model,
      number: at + 1,
      name: `step ${String(at + 1)}`,
      status: at === 59 || at === 69 ? ('failed' as const) : ('passed' as const),
    }));
    // Step 70 failed and left no lines: nothing opens it, and it is drawn all the same.
    const log = {
      ...LOG,
      steps: steps
        .filter(step => step.number !== 70)
        .map(step => ({
          number: step.number,
          name: step.name,
          failed: step.status === 'failed',
          text: step.number === 80 ? 'the hose' : `ran ${String(step.number)}`,
        })),
    };
    const client: PullsClient = {
      call: async <Answer,>(route: string): Promise<Answer> =>
        (route === JOB_LOG_ROUTE
          ? { ...log, jobId: red.id }
          : { ...run, jobs: [{ ...red, steps }] }) as unknown as Answer,
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    const numbers = () =>
      [...mounted.container.querySelectorAll('[data-ci-step]')].map(each => Number(each.getAttribute('data-ci-step')));
    const page = Array.from({ length: 25 }, (_, at) => at + 1);
    expect(numbers()).toEqual([...page, 60, 70]);
    expect(lines(mounted, 60)).toEqual(['1ran 60']);
    const box = must(mounted.container.querySelector<HTMLInputElement>('[data-ci-log-search]'), 'search');
    await type(box, 'hose');
    await interact(() => box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(numbers()).toEqual([...page, 60, 70, 80]);
    expect(lines(mounted, 80)).toEqual(['1the hose']);
    expect(mounted.container.querySelector('[data-ci-more-steps]')?.textContent).toContain('Showing 28 of 90 steps');
    // Folded shut they stay where they are.
    await click(row(mounted, 80));
    await click(row(mounted, 60));
    expect([numbers(), lines(mounted, 80), lines(mounted, 60)]).toEqual([[...page, 60, 70, 80], [], []]);
  });

  test('before there is a log the rows stand, and a press on one reads it and opens that one; after a refusal too', async () => {
    let refuse = true;
    let asked = 0;
    const run = failedRun();
    const client: PullsClient = {
      call: async <Answer,>(route: string, init?: { params?: Readonly<Record<string, string>> }): Promise<Answer> => {
        if (route !== JOB_LOG_ROUTE)
          return { ...run, jobs: run.jobs.map(job => ({ ...job, status: 'failed' as const })) } as unknown as Answer;
        const jobId = Number(init?.params?.jobId);
        if (jobId === run.jobs[0]?.id) return { ...LOG, jobId } as unknown as Answer;
        asked += 1;
        if (refuse) throw new Error('GitHub did not answer');
        return { ...LOG, jobId } as unknown as Answer;
      },
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'the first', interact);
    const second = { container: must(mounted.container.querySelectorAll('[data-ci-job]')[1], 'the second job') };
    expect(second.container.querySelectorAll('[data-ci-step]')).toHaveLength(4);
    await click(row(second, 1));
    await settleUntil(() => second.container.querySelector('[data-ci-log-failed-read]') !== null, 'refusal', interact);
    expect(second.container.querySelectorAll('[data-ci-step]')).toHaveLength(4);
    refuse = false;
    await click(row(second, 1));
    await settleUntil(() => second.container.querySelector('[data-ci-log-ready]') !== null, 'the log', interact);
    expect(asked).toBe(2);
    expect(lines(second, 1)).toEqual(['1Runner 2.1', '2ready']);
    // The failed one is open as ever.
    expect(lines(second, 3)).toHaveLength(3);
  });

  test('a pressed step that wrote nothing says so', async () => {
    const { mounted } = await drawn({
      ...failedRun(),
      jobs: failedRun().jobs.map(job => ({ ...job, status: 'failed' as const })),
    });
    const second = { container: must(mounted.container.querySelectorAll('[data-ci-job]')[1], 'the second job') };
    await click(row(second, 2));
    await settleUntil(() => second.container.querySelector('[data-ci-log-ready]') !== null, 'the log', interact);
    expect(second.container.querySelector('[data-ci-step="2"] [data-ci-log-none]')?.textContent).toBe(
      'The log has no lines of its own for this step.',
    );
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
