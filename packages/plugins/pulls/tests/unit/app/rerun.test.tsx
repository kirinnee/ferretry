import { afterEach, describe, expect, test } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import type { CiRun } from '../../../contract/wire.ts';
import { CiEndpoints } from '../../../contract/index.ts';

import { CiRunPage } from '../../../app/features/ci-run/ci-run-page.tsx';
import { CiTab } from '../../../app/features/ci-run/ci-runs-list.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { RerunButton } from '../../../app/features/rerun/rerun-button.tsx';
import { canRerun, rerunUnavailable } from '../../../app/features/rerun/rerun-model.ts';
import { shownPhase } from '../../../app/features/rerun/use-rerun.ts';
import { CANCELLED_RUN } from '../../fixtures/flame-runs.ts';
import { checkRun, failedRun, NOW, passingRun, runningRun } from '../../fixtures/ci-run-views.ts';

const RUN_ROUTE = CiEndpoints.run.key;
const RUNS_ROUTE = CiEndpoints.runs.key;

const PROJECT = '11111111-1111-4111-8111-111111111111';
const SCOPE = { project: PROJECT, repo: { owner: 'octo', name: 'hello' } };
const RERUN = 'POST /v1/pulls/:project/:repo/runs/:runId/rerun';

interface Call {
  readonly route: string;
  readonly params: Readonly<Record<string, string>> | undefined;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>> | undefined;
}

/** A client that answers reads from `answers` and every re-run through `onRerun`. */
function scripted(onRerun: (call: Call, count: number) => unknown, answers: Readonly<Record<string, unknown>> = {}) {
  const calls: Call[] = [];
  const client: PullsClient = {
    call: (async (
      route: string,
      init?: { params?: Record<string, string>; body?: unknown; headers?: Record<string, string> },
    ) => {
      const call = { route, params: init?.params, body: init?.body, headers: init?.headers };
      calls.push(call);
      if (route === RERUN) return await onRerun(call, calls.filter(each => each.route === RERUN).length);
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer;
    }) as PullsClient['call'],
  };
  const sent = () => calls.filter(call => call.route === RERUN);
  return { client, calls, sent };
}

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });
const button = (mounted: Mounted) => mounted.container.querySelector<HTMLButtonElement>('[data-rerun-button]');
const phase = (mounted: Mounted) => mounted.container.querySelector('[data-rerun]')?.getAttribute('data-rerun-phase');
const tap = async (mounted: Mounted) => {
  const target = must(button(mounted), 'the re-run button');
  await interact(() => target.click());
};
const setOnline = async (online: boolean) => {
  Object.defineProperty(globalThis.navigator, 'onLine', { value: online, configurable: true });
  await interact(() => globalThis.dispatchEvent(new Event(online ? 'online' : 'offline')));
};

afterEach(async () => {
  await setOnline(true);
});

const withRun = (run: CiRun, client: PullsClient, onSent = () => undefined) => (
  <RerunButton client={client} scope={SCOPE} run={run} onSent={onSent} />
);

describe('which runs offer a re-run', () => {
  test('a finished Actions run that failed or was cancelled; nothing else', () => {
    expect(canRerun(failedRun())).toBe(true);
    expect(canRerun(CANCELLED_RUN)).toBe(true);
    expect(canRerun(passingRun())).toBe(false);
    expect(canRerun(runningRun())).toBe(false);
    expect(canRerun(checkRun())).toBe(false);
  });

  test('a red check from another CI is told why it has no button; a green one is told nothing', () => {
    expect(rerunUnavailable({ ...checkRun(), status: 'failed' })).toBe(true);
    expect(rerunUnavailable({ ...checkRun(), status: 'cancelled' })).toBe(true);
    expect(rerunUnavailable({ ...checkRun(), status: 'passed' })).toBe(false);
    expect(rerunUnavailable(failedRun())).toBe(false);
  });

  test('a started or unknown re-run ends when GitHub shows a later attempt; the rest stay', () => {
    const started = { status: 'started', attempt: 1 } as const;
    expect(shownPhase(started, { attempt: 1 })).toEqual(started);
    expect(shownPhase(started, { attempt: 2 })).toEqual({ status: 'idle' });
    expect(shownPhase({ status: 'unknown', attempt: 1 }, { attempt: 2 })).toEqual({ status: 'idle' });
    expect(shownPhase({ status: 'failed', message: 'x' }, { attempt: 9 })).toEqual({ status: 'failed', message: 'x' });
  });
});

describe('the re-run button', () => {
  test('sends nothing until tapped, then sends ONE re-run with the run in the path and the id in the header', async () => {
    const { client, sent } = scripted(() => ({ kind: 'sent', replayed: false }));
    const run = failedRun();
    const mounted = await mount(withRun(run, client));
    expect(button(mounted)?.textContent).toContain('Re-run failed jobs');
    expect(sent()).toHaveLength(0);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'started', 'started', interact);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.params).toEqual({ project: PROJECT, repo: 'octo~hello', runId: String(run.id) });
    expect(sent()[0]?.body).toEqual({});
    expect(sent()[0]?.headers?.['x-fy-request-id']?.length).toBeGreaterThanOrEqual(16);
    expect(mounted.container.textContent).toContain('Re-run started');
    // Nothing more to press while GitHub shows the new attempt.
    expect(button(mounted)).toBeNull();
    await mounted.unmount();
  });

  test('without a platform uuid the request id is still long enough and unique per run', async () => {
    const keep = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const { client, sent } = scripted(() => ({ kind: 'sent', replayed: false }));
      const mounted = await mount(withRun(failedRun(), client));
      await tap(mounted);
      await settleUntil(() => phase(mounted) === 'started', 'started', interact);
      expect(sent()[0]?.headers?.['x-fy-request-id']).toMatch(/^r[0-9a-z]{15,39}$/u);
      await mounted.unmount();
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: keep, configurable: true });
    }
  });

  test('a double tap sends one', async () => {
    let release: (() => void) | undefined;
    const { client, sent } = scripted(
      () =>
        new Promise(resolve => {
          release = () => resolve({ kind: 'sent', replayed: false });
        }),
    );
    const mounted = await mount(withRun(failedRun(), client));
    const target = must(button(mounted), 'the button');
    await interact(() => {
      target.click();
      target.click();
    });
    expect(phase(mounted)).toBe('sending');
    expect(button(mounted)?.getAttribute('aria-busy')).toBe('true');
    expect(sent()).toHaveLength(1);
    await interact(() => release?.());
    await settleUntil(() => phase(mounted) === 'started', 'started', interact);
    expect(sent()).toHaveLength(1);
    await mounted.unmount();
  });

  test('a refusal is shown in the daemon’s words, and a new tap is a new request', async () => {
    const { client, sent } = scripted((_call, count) => {
      if (count === 1) throw refusal('pulls_rerun_already_running', 'This run is still going. Wait for it to end.');
      return { kind: 'sent', replayed: false };
    });
    const mounted = await mount(withRun(failedRun(), client));
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'failed', 'failed', interact);
    expect(mounted.container.querySelector('[data-rerun-result="failed"]')?.textContent).toContain('still going');
    expect(mounted.container.textContent).not.toContain('Re-run started');
    expect(button(mounted)?.disabled).toBe(false);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'started', 'started', interact);
    const [first, second] = sent();
    expect(first?.headers?.['x-fy-request-id']).not.toBe(second?.headers?.['x-fy-request-id']);
    await mounted.unmount();
  });

  test('an answer that may not have come is "not known", the page is told to look, and Check again looks again', async () => {
    let looked = 0;
    const { client } = scripted(() => ({ kind: 'unknown' }));
    const mounted = await mount(
      withRun(failedRun(), client, () => {
        looked += 1;
      }),
    );
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'unknown', 'unknown', interact);
    expect(mounted.container.querySelector('[data-rerun-result="unknown"]')?.textContent).toContain('not known');
    expect(mounted.container.textContent).not.toContain('Re-run started');
    expect(looked).toBe(1);
    const again = must(
      [...mounted.container.querySelectorAll('button')].find(each => each.textContent === 'Check again'),
      'Check again',
    );
    await interact(() => again.click());
    expect(looked).toBe(2);
    // Held: no second re-run can be sent from here until GitHub shows a new attempt.
    expect(button(mounted)).toBeNull();
    await mounted.unmount();
  });

  test.each([
    ['a call that died on the carrier', Object.assign(new Error('the connection dropped'), { carrier: true })],
    ['a receipt still in flight', refusal('in_flight', 'still running')],
    ['a receipt that lost its outcome', refusal('outcome_unknown', 'restarted')],
  ])('%s is "not known", never "failed"', async (_name, cause) => {
    const { client } = scripted(() => {
      throw cause;
    });
    const mounted = await mount(withRun(failedRun(), client));
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'unknown', 'unknown', interact);
    expect(mounted.container.querySelector('[data-rerun-result="failed"]')).toBeNull();
    await mounted.unmount();
  });

  test('offline it is off and says "not sent"; online again it is back', async () => {
    const { client, sent } = scripted(() => ({ kind: 'sent', replayed: false }));
    await setOnline(false);
    const mounted = await mount(withRun(failedRun(), client));
    expect(button(mounted)?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain('Not sent: you are offline.');
    await interact(() => button(mounted)?.click());
    expect(sent()).toHaveLength(0);
    await setOnline(true);
    expect(button(mounted)?.disabled).toBe(false);
    expect(mounted.container.textContent).not.toContain('Not sent');
    await mounted.unmount();
  });

  test('a passing or running run has no button; a red check from another CI has a line and no button', async () => {
    const { client } = scripted(() => ({ kind: 'sent', replayed: false }));
    for (const run of [passingRun(), runningRun()]) {
      const mounted = await mount(withRun(run, client));
      expect(mounted.container.querySelector('[data-rerun]')).toBeNull();
      expect(mounted.container.textContent).toBe('');
      await mounted.unmount();
    }
    const red = await mount(withRun({ ...checkRun(), status: 'failed' }, client));
    expect(button(red)).toBeNull();
    const line = must(red.container.querySelector('[data-rerun-unavailable]'), 'the line');
    expect(line.textContent).toContain('another CI');
    expect(line.getAttribute('title')).toContain('another CI');
    await red.unmount();
  });
});

describe('on the run page', () => {
  const page = (client: PullsClient) => (
    <RouterProvider>
      <CiRunPage client={client} scope={SCOPE} runId={1} nowMs={NOW} />
    </RouterProvider>
  );

  test('a red run offers one button; tapping it re-runs and reads the run again without a loading flash', async () => {
    const run = failedRun();
    const { client, sent, calls } = scripted(() => ({ kind: 'sent', replayed: false }), { [RUN_ROUTE]: run });
    const mounted = await mount(page(client));
    await settleUntil(() => mounted.container.querySelector('[data-ci-run-page]') !== null, 'the run', interact);
    expect(mounted.container.querySelectorAll('[data-rerun-button]')).toHaveLength(1);
    const reads = () => calls.filter(call => call.route === RUN_ROUTE).length;
    const before = reads();
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'started', 'started', interact);
    await settleUntil(() => reads() > before, 'a second read', interact);
    expect(sent()).toHaveLength(1);
    // The page never went back to loading: the run is still drawn.
    expect(mounted.container.querySelector('[data-ci-run-page]')).not.toBeNull();
    await mounted.unmount();
  });

  test('a passing run has no button', async () => {
    const { client } = scripted(() => ({ kind: 'sent', replayed: false }), { [RUN_ROUTE]: passingRun() });
    const mounted = await mount(page(client));
    await settleUntil(() => mounted.container.querySelector('[data-ci-run-page]') !== null, 'the run', interact);
    expect(mounted.container.querySelector('[data-rerun]')).toBeNull();
    await mounted.unmount();
  });
});

describe('on the CI tab', () => {
  const href = (_daemon: string, plugin: string, screen: string, params: Readonly<Record<string, string>> = {}) =>
    `/d/${plugin}/${screen}/${params.runId ?? ''}`;
  const tab = (client: PullsClient) => (
    <RouterProvider>
      <ScreenHrefProvider href={href}>
        <CiTab client={client} daemon="workstation" scope={SCOPE} target={{ pr: 7 }} nowMs={NOW} />
      </ScreenHrefProvider>
    </RouterProvider>
  );

  test('a red Actions run has its button under the row (outside the link); a red check has the line; a green run nothing', async () => {
    const red = failedRun();
    const redCheck = { ...checkRun(), id: 777, status: 'failed' as const };
    const { client, sent } = scripted(() => ({ kind: 'sent', replayed: false }), {
      [RUNS_ROUTE]: [red, passingRun(), redCheck],
    });
    const mounted = await mount(tab(client));
    await settleUntil(() => mounted.container.querySelector('[data-ci-tab]') !== null, 'the tab', interact);
    expect(mounted.container.querySelectorAll('[data-rerun-button]')).toHaveLength(1);
    expect(mounted.container.querySelectorAll('[data-rerun-unavailable]')).toHaveLength(1);
    const row = must(mounted.container.querySelector(`[data-ci-run="${red.id}"]`), 'the red row');
    const inButton = must(row.querySelector('[data-rerun-button]'), 'the button');
    expect(inButton.closest('a')).toBeNull();
    await interact(() => (inButton as HTMLButtonElement).click());
    await settleUntil(() => phase(mounted) === 'started', 'started', interact);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]?.params?.runId).toBe(String(red.id));
    await mounted.unmount();
  });
});
