import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import type { PluginClient, ScreenProps } from '@ferretry/kernel/manifest';
import type { Weeks } from '../../../contract/index.ts';
import { createWeeksScreen } from '../../../app/views/weeks-screen.tsx';

ensureDom();
let mounted: Mounted | null = null;
// The links hold the machine of the address, so it is set here and never taken over from another file.
beforeEach(() => window.history.replaceState(null, '', '/d/oak/dora/F7'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  window.history.replaceState(null, '', '/');
});
const flush = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};

const HOUR = 3_600_000;
const quiet = { finished: 0, approved: 0, medianMs: null, cameBack: 0, repairs: 0, repairMedianMs: null, slowest: [] };
const weeks: Weeks = {
  v: 1,
  project: 'unfiled',
  computedAt: '2026-11-16T12:00:00.000Z',
  weeks: [
    {
      ...quiet,
      from: '2026-11-09T12:00:00.000Z',
      to: '2026-11-16T12:00:00.000Z',
      finished: 2,
      approved: 2,
      medianMs: 5 * HOUR,
      slowest: [{ id: 'F7', title: 'Paint the garden door', ms: 28 * HOUR }],
    },
    { ...quiet, from: '2026-11-02T12:00:00.000Z', to: '2026-11-09T12:00:00.000Z' },
    { ...quiet, finished: 1, medianMs: HOUR, from: '2026-10-26T12:00:00.000Z', to: '2026-11-02T12:00:00.000Z' },
    { ...quiet, from: '2026-10-19T12:00:00.000Z', to: '2026-10-26T12:00:00.000Z' },
    { ...quiet, from: '2026-10-12T12:00:00.000Z', to: '2026-10-19T12:00:00.000Z' },
  ],
  notes: ['One thing is not in it.'],
};
const open = async (answers: readonly (Weeks | Error)[]) => {
  const asked: unknown[] = [];
  const client: Pick<PluginClient, 'call'> = {
    call: async <T,>(route: string, init?: { readonly params?: unknown }) => {
      const answer = answers[Math.min(asked.length, answers.length - 1)];
      asked.push([route, init?.params]);
      if (answer instanceof Error) throw answer;
      return answer as T;
    },
  };
  const Screen = createWeeksScreen(client);
  mounted = await mount(<Screen {...({ params: { task: 'F7' } } as unknown as ScreenProps)} />);
  await flush();
  return { box: mounted.container, asked };
};

describe('the page of the last weeks', () => {
  test('one row a week, the longest with their pages, and what is missing', async () => {
    const { box, asked } = await open([weeks]);
    expect(asked).toEqual([['GET /v1/dora/tasks/:taskId/weeks', { taskId: 'F7' }]]);
    const rows = [...box.querySelectorAll('.fy-weeks__list > li')].map(row => row.textContent);
    expect(rows).toHaveLength(3);
    for (const words of ['Last 7 days', '2 finished', 'half of them within 5 h', 'Paint the garden door', '1 day 4 h'])
      expect(rows[0]).toContain(words);
    expect(rows[1]).toContain('Nothing was finished.');
    expect(rows[2]).toContain('in 1 h');
    expect(box.textContent).toContain('Nothing was finished in the 2 weeks before.');
    expect(box.textContent).toContain('One thing is not in it.');
    expect([...box.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual([
      '/d/oak/task/F7',
      '/d/oak/task/F7',
    ]);
  });

  test('the weeks stand side by side, the oldest left, and a press leads to the row of its week', async () => {
    const { box } = await open([weeks]);
    const bars = [...box.querySelectorAll<HTMLButtonElement>('.fy-weekbars button')];
    expect(bars.map(bar => bar.getAttribute('aria-label'))).toEqual([
      'Oct 26 to Nov 2: 1 finished, in 1 h',
      'Nov 2 to Nov 9: nothing was finished',
      'Last 7 days: 2 finished, half of them within 5 h',
    ]);
    expect(bars.map(bar => [...bar.children].map(each => each.textContent))).toEqual([
      ['1', '1h', 'Nov\n2'],
      ['0', '–', 'Nov\n9'],
      ['2', '5h', 'Today'],
    ]);
    const share = (bar: Element | undefined) => (bar as HTMLElement).style.getPropertyValue('--share');
    expect([...(bars[0]?.children ?? [])].slice(0, 2).map(share)).toEqual(['0.5', '0.2']);
    await interact(() => bars[0]?.click());
    expect(document.activeElement?.textContent).toBe('Oct 26 to Nov 2');
  });

  test('one week alone has nothing to be compared with', async () => {
    const { box } = await open([{ ...weeks, weeks: weeks.weeks.slice(0, 1) }]);
    expect(box.querySelector('.fy-weekbars')).toBeNull();
  });

  test('a read that failed is said, and Try again reads once more', async () => {
    const { box, asked } = await open([new Error('down'), weeks]);
    expect(box.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
    await interact(() => box.querySelector('button')?.click());
    await flush();
    expect(asked).toHaveLength(2);
    expect(box.textContent).toContain('2 finished');
  });
});
