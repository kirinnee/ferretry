import { describe, expect, test } from 'bun:test';
import { interact, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { JOB_LOG_ROUTE, type CiClient } from '../../../app/features/ci-run/ci-api.ts';
import { CiRunPage } from '../../../app/features/ci-run/ci-run-page.tsx';
import type { CiJobLog } from '../../../contract/job-log.ts';
import { failedRun, NOW } from '../../fixtures/ci-run-views.ts';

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

describe('Show log on a failed job', () => {
  test('reads the log only when asked, opens the failed step first with numbered lines, keeps the others shut', async () => {
    const calls: string[] = [];
    const client: CiClient = {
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
    await settleUntil(
      () => mounted.container.querySelector('[data-ci-job-status="failed"] [data-ci-log]') !== null,
      'log control',
      interact,
    );
    expect(calls.some(call => call.startsWith(JOB_LOG_ROUTE))).toBe(false);
    const button = must(
      [...mounted.container.querySelectorAll('button')].find(each => (each.textContent ?? '').includes('Show log')),
      'Show log',
    );
    await click(button);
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
    const client: CiClient = {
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
    await settleUntil(() => mounted.container.querySelector('[data-ci-log]') !== null, 'log control', interact);
    await click(
      must(
        [...mounted.container.querySelectorAll('button')].find(each => (each.textContent ?? '').includes('Show log')),
        'Show log',
      ),
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-failed-read]') !== null, 'failure', interact);
    expect(mounted.container.textContent).toContain('may have expired');
    expect(mounted.container.textContent).toContain('Try again');
  });

  const open = async (log: CiJobLog) => {
    const client: CiClient = {
      call: async <Answer,>(route: string, init?: { params?: Readonly<Record<string, string>> }): Promise<Answer> =>
        (route === JOB_LOG_ROUTE ? { ...log, jobId: Number(init?.params?.jobId) } : failedRun()) as Answer,
    };
    const mounted = await mount(
      <RouterProvider>
        <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
      </RouterProvider>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log]') !== null, 'log control', interact);
    await click(
      must(
        [...mounted.container.querySelectorAll('button')].find(each => (each.textContent ?? '').includes('Show log')),
        'Show log',
      ),
    );
    await settleUntil(() => mounted.container.querySelector('[data-ci-log-ready]') !== null, 'log ready', interact);
    return mounted;
  };

  test('a dense log mounts only the rows near the viewport, however many lines it has, and says how to reach the end', async () => {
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
    expect(rows[0]?.getAttribute('data-ci-log-line')).toBe('1');
    expect(mounted.container.textContent).toContain('Go to the end (100000 lines)');
  });

  test('says when the END of a huge log was never read, apart from a cut front', async () => {
    const mounted = await open({ ...LOG, truncated: true, endMissing: true, totalBytes: 64 * 1024 * 1024 });
    const note = must(mounted.container.querySelector('[data-ci-log-cut]'), 'the note');
    expect(note.getAttribute('data-ci-log-cut')).toBe('end');
    expect(note.textContent).toContain('too large to read to its end');
    expect(note.textContent).toContain('64 MiB');
    expect(note.textContent).not.toContain('only its end is shown');
  });
});
