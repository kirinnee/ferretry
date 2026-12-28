import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted, RouterProvider } from '@ferretry/app/testing';
import { instantFromEpochMs } from '@ferretry/std';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoundsPanel, RoundDetailSections } from '../../../rounds/app/views/round-detail.tsx';
import { ageLabel, runText, watchFacts } from '../../../rounds/app/lib/detail-view.ts';
import { projectRoundDetail } from '../../daemon/lib/rounds/detail.ts';
import { ROUND, RUN, WATCH, detailFacts, finding, STALLED_TRIP, TRIP, ledger } from '../support/detail-facts.ts';
import type { RoundDetail } from '../../contract/index.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const flush = async () => {
  for (let n = 0; n < 8; n++) await Promise.resolve();
};
const empty = () => projectRoundDetail(detailFacts({ run: undefined, round: undefined, judgement: null }));
const fakeClient = (
  read: (route: string, init: unknown) => unknown | Promise<unknown>,
): Pick<PluginClient, 'call'> => ({
  call: async <T,>(route: string, init?: unknown) => (await read(route, init)) as T,
});

describe('the loops-owned rounds panel', () => {
  test('nothing draws null; rounds, watch, pending approval and tripped choices draw in their own sections', async () => {
    expect(RoundDetailSections({ detail: empty(), now: 10 })).toBeNull();
    const held = ledger([
      finding({ file: 'a.ts', line: 2 }),
      finding({
        id: 'v',
        issue: 'v',
        file: 'b.ts',
        severity: 'medium',
        evidence: [{ kind: 'code-reading', detail: 'read this' }],
      }),
      finding({ id: 'n', issue: 'n', severity: 'low', evidence: [] }),
    ]);
    const detail = projectRoundDetail(
      detailFacts({
        run: { ...RUN, state: 'tripped', reason: 'deadline' },
        ledger: held,
        queue: { toStart: held.rounds.at(-1)?.verify ?? [], pending: [] },
        round: { ...ROUND, missed: true },
        decision: STALLED_TRIP,
        watch: WATCH,
        askId: '^A12',
      }),
    );
    mounted = await mount(<RoundDetailSections detail={detail} now={10} />);
    const root = mounted.container;
    expect([...root.querySelectorAll('[data-section]')].map(node => node.getAttribute('data-section'))).toEqual([
      'rounds',
      'watch',
    ]);
    for (const text of [
      'Needs',
      'To verify',
      'Small notes, not fixed',
      'Recorded judge outcome',
      'stop',
      'More rounds',
      'New spec',
      'Drop it',
      '^A12',
      'waiting for the spec to be approved: no probe has run',
    ])
      expect(root.textContent).toContain(text);
    expect(root.textContent).not.toContain('Split it');
    expect(root.textContent).not.toContain('Change the spec');
    expect(root.querySelectorAll('.kt-badge').length).toBeGreaterThan(4);
    // Under a machine the link carries its place (`/d/<daemon>`): another suite may have noted one for the process.
    expect(root.querySelector('a')?.getAttribute('href')).toMatch(/\/agenda\?ask=A12$/u);
    expect(root.querySelector('.fy-work-tag')).toBeNull();
  });

  test('the step back is ONE row beside the rounds: the sentence the owner reads, and why', async () => {
    const none = projectRoundDetail(detailFacts());
    mounted = await mount(<RoundDetailSections detail={none} now={10} />);
    expect(mounted.container.querySelector('[data-step-back]')).toBeNull();
    await mounted.unmount();
    const stepped = projectRoundDetail(
      detailFacts({
        stepBack: { round: 3, decision: 'redesign', invariant: 'one owner per row', why: 'three rounds, three doors' },
      }),
    );
    mounted = await mount(<RoundDetailSections detail={stepped} now={10} />);
    const row = mounted.container.querySelector('[data-step-back]');
    expect(row?.getAttribute('data-step-back')).toBe('redesign');
    expect(row?.textContent).toContain('Stepped back after round 3: redesign, invariant: one owner per row');
    expect(row?.textContent).toContain('three rounds, three doors');
    expect(mounted.container.querySelectorAll('[data-step-back]')).toHaveLength(1);
  });

  test('the breaker link opens the agenda item on THIS machine through the router, and is a real tap target', async () => {
    const detail = projectRoundDetail(
      detailFacts({
        run: { ...RUN, state: 'tripped', reason: 'deadline' },
        round: { ...ROUND, missed: true },
        decision: STALLED_TRIP,
        askId: '^A12',
      }),
    );
    const here = window.location.pathname;
    window.history.pushState(null, '', '/d/lap/board/F4');
    try {
      mounted = await mount(
        <RouterProvider>
          <RoundDetailSections detail={detail} now={10} />
        </RouterProvider>,
      );
      const link = mounted.container.querySelector('a') as HTMLAnchorElement;
      expect(link.getAttribute('href')).toBe('/d/lap/agenda?ask=A12');
      expect(link.className).toContain('fy-round-detail__link');
      await interact(() => link.click());
      expect(window.location.pathname + window.location.search).toBe('/d/lap/agenda?ask=A12');
    } finally {
      window.history.pushState(null, '', here);
    }
  });

  test('a stalled trip no longer draws the lift-the-hold sentence', async () => {
    const detail = projectRoundDetail(
      detailFacts({ run: { ...RUN, state: 'tripped', reason: 'same needs' }, decision: STALLED_TRIP, askId: '^A12' }),
    );
    mounted = await mount(<RoundDetailSections detail={detail} now={10} />);
    expect(mounted.container.querySelector('[data-hold]')).toBeNull();
    expect(mounted.container.textContent).not.toContain('fy task stage F12 work');
  });

  test('watch-only and current judge gaps, waiting reads and a missing agenda item stay visible', async () => {
    const watch = {
      ...WATCH,
      approval: 'approved' as const,
      recent: [
        { tickAt: WATCH.stats.startedAt, at: WATCH.stats.startedAt, outcome: 'quiet' as const, reason: 'unchanged' },
        {
          tickAt: instantFromEpochMs(Date.parse(WATCH.stats.startedAt) + 60_000),
          at: instantFromEpochMs(Date.parse(WATCH.stats.startedAt) + 60_000),
          outcome: 'wake' as const,
          reason: 'changed',
        },
      ],
    };
    const detail = { ...empty(), watch };
    mounted = await mount(<RoundDetailSections detail={detail} now={10} />);
    expect(mounted.container.querySelector('[data-section="rounds"]')).toBeNull();
    expect(mounted.container.textContent).toContain('unchanged');
    await mounted.unmount();
    const tripped = projectRoundDetail(
      detailFacts({ run: { ...RUN, state: 'tripped', reason: '' }, decision: STALLED_TRIP }),
    );
    mounted = await mount(<RoundDetailSections detail={tripped} now={10} />);
    expect(mounted.container.textContent).toContain('The item for your choice is being raised.');
    expect(mounted.container.textContent).not.toContain('Inbox');
    expect(mounted.container.textContent).toContain('The same needs stayed open.');
    await mounted.unmount();
    // a deadline trip failed the task and raises no item: the panel shows the reason and promises no choice
    const deadline = projectRoundDetail(detailFacts({ run: { ...RUN, state: 'tripped', reason: '' }, decision: TRIP }));
    expect(deadline.breaker).toBeNull();
    mounted = await mount(<RoundDetailSections detail={deadline} now={10} />);
    expect(mounted.container.textContent).toContain('The deadline has passed.');
    expect(mounted.container.querySelector('[aria-label="Breaker choices"]')).toBeNull();
    expect(mounted.container.textContent).not.toContain('Choose on the item on your agenda');
    expect(mounted.container.textContent).not.toContain('is being raised');
    await mounted.unmount();
    mounted = await mount(
      <RoundDetailSections
        detail={projectRoundDetail(
          detailFacts({ verdicts: [], judgement: 'waiting for the reviewers to send their verdicts' }),
        )}
        now={10}
      />,
    );
    expect(mounted.container.textContent).toContain('waiting for the reviewers');
  });

  test('the judge\u2019s last another-round shows its round, head and reasons while the new round says what it waits for', async () => {
    const detail = projectRoundDetail(
      detailFacts({
        judgement: 'waiting for the builder or fixer to finish and checkpoint',
        recorded: { round: 1, head: 'a'.repeat(40), reasons: ['one blocking need is open'] },
      }),
    );
    expect(detail.judge).toMatchObject({ outcome: 'another-round', round: 1, head: 'a'.repeat(40) });
    mounted = await mount(<RoundDetailSections detail={detail} now={10} />);
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('another-round · round 1 on aaaaaaa');
    expect(text).toContain('one blocking need is open');
    expect(text).toContain('Now: waiting for the builder or fixer to finish and checkpoint');
    await mounted.unmount();
    // A run that passed shows its recorded pass and nothing about another round, whatever was recorded before.
    mounted = await mount(
      <RoundDetailSections
        detail={projectRoundDetail(
          detailFacts({
            run: { ...RUN, state: 'passed' },
            recorded: { round: 1, head: 'a'.repeat(40), reasons: ['one blocking need is open'] },
          }),
        )}
        now={10}
      />,
    );
    expect(mounted.container.textContent).toContain('Recorded judge outcome');
    expect(mounted.container.textContent).not.toContain('another-round');
  });

  test('the mounted panel reads its task through the typed route and starts over on another subject', async () => {
    const sent: { route: string; init: unknown }[] = [];
    let detail: RoundDetail = empty();
    const Panel = createRoundsPanel(
      fakeClient((route, init) => {
        sent.push({ route, init });
        return detail;
      }),
    );
    mounted = await mount(<Panel subject="F12" />);
    await interact(flush);
    expect(mounted.container.textContent).toBe('');
    expect(sent).toEqual([
      {
        route: 'GET /v1/rounds/:task/detail',
        init: { params: { task: 'F12' }, signal: expect.any(AbortSignal) },
      },
    ]);
    detail = { ...detail, watch: { ...WATCH, stats: { ...WATCH.stats, checks: 7, quietRun: 7 } } };
    await mounted.render(<Panel subject="F13" />);
    await interact(flush);
    expect(sent.at(-1)?.init).toMatchObject({ params: { task: 'F13' } });
    expect(mounted.container.textContent).toContain('7 in a row');
  });

  test('the mounted panel reads the same task again every 15 s (a quiet watch check shows), and stops when unmounted', async () => {
    // Only the panel's own 15 s timer is held; every other timer is the real one.
    const { setTimeout: later, clearTimeout: forget } = globalThis;
    const armed = new Map<unknown, () => void>();
    const timers = [
      spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => {
        if (ms !== 15_000) return later(run, ms);
        const handle = {};
        armed.set(handle, run);
        return handle;
      }) as never),
      spyOn(globalThis, 'clearTimeout').mockImplementation(((handle: unknown) => {
        if (!armed.delete(handle)) forget(handle as never);
      }) as never),
    ];
    try {
      let detail: RoundDetail = empty();
      const Panel = createRoundsPanel(fakeClient(() => detail));
      mounted = await mount(<Panel subject="F12" />);
      await interact(flush);
      expect([mounted.container.textContent, armed.size]).toEqual(['', 1]);
      detail = { ...detail, watch: { ...WATCH, stats: { ...WATCH.stats, checks: 7, quietRun: 7 } } };
      await interact(async () => {
        const due = [...armed.values()];
        armed.clear();
        for (const run of due) run();
        await flush();
      });
      expect(mounted.container.textContent).toContain('7 in a row');
      expect(armed.size).toBe(1);
      await mounted.unmount();
      mounted = null;
      expect(armed.size).toBe(0);
    } finally {
      for (const timer of timers) timer.mockRestore();
    }
  });

  test('no subject starts no read, an unavailable read shows an error, and so does an answer that is not a detail', async () => {
    let reads = 0;
    let answer: () => unknown = () => {
      throw new Error('offline');
    };
    const Panel = createRoundsPanel(
      fakeClient(() => {
        reads++;
        return answer();
      }),
    );
    mounted = await mount(<Panel />);
    expect(reads).toBe(0);
    await mounted.render(<Panel subject="F12" />);
    await interact(flush);
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe('The review rounds could not be read.');
    // The error's own words stand behind a press, and "Try again" reads once more.
    expect(mounted.container.querySelector('details:not([open])')?.textContent).toContain('offline');
    const before = reads;
    const again = [...mounted.container.querySelectorAll('button')].find(each => each.textContent === 'Try again');
    answer = () => empty();
    await interact(() => again?.click());
    await interact(flush);
    expect(reads).toBe(before + 1);
    expect(mounted.container.querySelector('[role="alert"]')).toBeNull();
    answer = () => ({ wrong: true });
    await mounted.render(<Panel subject="F14" />);
    await interact(flush);
    expect(mounted.container.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe('detail reads and wording', () => {
  test('watch facts and age labels preserve the moved wording, including every window state', () => {
    const at = '2027-01-01T00:00:00.000Z';
    const start = Date.parse(at);
    expect(ageLabel(undefined, start)).toBeNull();
    expect(ageLabel('bad', start)).toBeNull();
    expect(ageLabel(at, start - 1)).toBe('now');
    expect(ageLabel(at, start + 60_000)).toBe('1m');
    expect(ageLabel(at, start + 3_600_000)).toBe('1h');
    expect(ageLabel(at, start + 86_400_000)).toBe('1d');
    for (const state of ['active', 'passed', 'tripped', 'stopped'] as const) expect(runText(state)).not.toBe('');
    for (const state of ['running', 'passed-quiet', 'passed-with-wakes', 'stopped'] as const) {
      const facts = watchFacts(
        {
          ...WATCH,
          approval: 'approved',
          window: { state, canProve: true },
          stats: { ...WATCH.stats, lastRunAt: instantFromEpochMs(start) },
        },
        start,
      );
      expect(facts.find(row => row.label === 'Last check')?.value).toBe('now ago');
      expect(facts.find(row => row.label === 'Proves')?.value).toContain('yes');
    }
    expect(watchFacts(WATCH, start).find(row => row.label === 'Last check')?.value).toBe('none yet');
  });
});
