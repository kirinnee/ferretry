import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import { forgetFoldStores } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type Wish, WISH_PARTS } from '../../../contract/index.ts';
import {
  backLine,
  closedLine,
  lengthText,
  moneyText,
  PART_LOOKS,
  shareText,
  spanLine,
  timesText,
  tokensText,
} from '../../../app/lib/words.ts';
import { createWishPanel } from '../../../app/views/wish-panel.tsx';

ensureDom();
let mounted: Mounted | null = null;
beforeEach(() => {
  window.localStorage.clear();
  forgetFoldStores();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const flush = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};

const HOUR = 3_600_000;
const money = { usdMicros: 12_400_000, inputTokens: 912, cachedInputTokens: 1_750_000, outputTokens: 9_100 };
const wish: Wish = {
  v: 1,
  task: 'F7',
  computedAt: '2026-11-03T12:00:00.000Z',
  start: { at: '2026-11-02T08:00:00.000Z', from: 'words' },
  end: { at: '2026-11-03T12:00:00.000Z', kind: 'yes' },
  wallMs: 28 * HOUR,
  parts: [
    { part: 'waiting-you', ms: 20 * HOUR, spend: null },
    { part: 'building', ms: 8 * HOUR, spend: money },
  ],
  strip: [
    { part: 'building', from: 0, to: 8 * HOUR },
    { part: 'waiting-you', from: 8 * HOUR, to: 28 * HOUR },
  ],
  spend: { ...money, why: 'Some of it has no known price.' },
  notPlaced: { ...money, usdMicros: 1_000_000 },
  ferrets: Array.from({ length: 7 }, (_, index) => ({
    id: `mfer0000-0000000${String(index)}`,
    name: index === 1 ? null : `ferret ${String(index)}`,
    role: index === 2 ? ('reviewed' as const) : ('worked' as const),
    workedMs: HOUR,
    spend: index === 3 ? null : money,
    status: index === 4 ? ('unreadable' as const) : ('read' as const),
  })),
  ferretsTotal: 7,
  cameBack: 2,
  planReplaced: 1,
  status: 'read',
  notes: ['One thing is not in it.'],
};

const daemon = (answers: readonly (Wish | Error)[]) => {
  const asked: string[] = [];
  const client: Pick<PluginClient, 'call'> = {
    call: async <T,>(route: string) => {
      const answer = answers[Math.min(asked.length, answers.length - 1)];
      asked.push(route);
      if (answer instanceof Error) throw answer;
      return answer as T;
    },
  };
  return { client, asked };
};
const press = async (element: Element | null | undefined) => {
  await interact(() => (element as HTMLElement).click());
  await flush();
};
const open = async (client: Pick<PluginClient, 'call'>) => {
  const Panel = createWishPanel(client);
  mounted = await mount(<Panel subject="F7" />);
  await press(mounted.container.querySelector('[data-fold-toggle]'));
  return mounted.container;
};

describe('the section on a task’s page', () => {
  test('closed it asks for nothing and says no figure; opened it asks once, and closed again it keeps both numbers', async () => {
    const { client, asked } = daemon([wish]);
    const Panel = createWishPanel(client);
    mounted = await mount(<Panel subject="F7" />);
    await flush();
    const box = mounted.container;
    const line = () => box.querySelector('[data-fold-summary]')?.textContent;
    expect(asked).toHaveLength(0);
    expect(line()).toBeUndefined();
    expect(box.textContent).toContain('From your words to your yes');
    await press(box.querySelector('[data-fold-toggle]'));
    expect(asked).toHaveLength(1);
    expect(box.querySelector('.fy-wish__length')?.textContent).toBe('1 day 4 h');
    await press(box.querySelector('[data-fold-toggle]'));
    expect(asked).toHaveLength(1);
    expect(box.querySelector('.fy-wish__length')).toBeNull();
    expect(line()).toBe('1 day 4 h, at least $12.40');
  });

  test('with no task it is not there', async () => {
    const Panel = createWishPanel(daemon([wish]).client);
    mounted = await mount(<Panel />);
    expect(mounted.container.textContent).toBe('');
  });

  test('says the length, each part, the cost, who worked on it and what is missing', async () => {
    const { client, asked } = daemon([wish]);
    const box = await open(client);
    expect(asked).toEqual(['GET /v1/dora/tasks/:taskId']);
    const text = box.textContent ?? '';
    for (const words of [
      '1 day 4 h',
      'It came back twice after it was built. Its plan was replaced once.',
      'Waited for you',
      '71%',
      'Building',
      'at least $12.40',
      '912 tokens read new, 1.75M read again from the cache, 9.1k written.',
      'Not in it: $1.00 that belongs to several tasks at once.',
      'A ferret that is gone',
      'Reviewer, 1 h at work',
      'time not known',
      'One thing is not in it.',
    ])
      expect(text).toContain(words);
    expect(box.querySelectorAll('.fy-wish__strip span')).toHaveLength(2);
    expect(box.querySelectorAll('.fy-wish__ferrets li')).toHaveLength(5);
    await press([...box.querySelectorAll('button')].find(button => button.textContent === 'Show all 7 ferrets'));
    expect(box.querySelectorAll('.fy-wish__ferrets li')).toHaveLength(7);
  });

  test('the five longest parts stand there, and the rest on a press', async () => {
    const parts = WISH_PARTS.slice(0, 7).map((part, index) => ({ part, ms: (7 - index) * HOUR, spend: null }));
    const box = await open(daemon([{ ...wish, parts }]).client);
    const all = () => [...box.querySelectorAll('button')].find(button => button.textContent === 'Show all 7');
    expect(box.querySelectorAll('.fy-wish__rows li')).toHaveLength(5);
    await press(all());
    expect(box.querySelectorAll('.fy-wish__rows li')).toHaveLength(7);
    expect(all()).toBeUndefined();
  });

  test('a read that failed is said, and Try again reads once more', async () => {
    const { client, asked } = daemon([new Error('down'), wish]);
    const box = await open(client);
    expect(box.querySelector('[role="alert"]')?.textContent).toContain('could not be read');
    await press([...box.querySelectorAll('button')].find(button => button.textContent === 'Try again'));
    expect(asked).toHaveLength(2);
    expect(box.textContent).toContain('1 day 4 h');
  });

  test('a read a limit cut is said; a wish with nothing in it draws no empty lists', async () => {
    const bare: Wish = {
      ...wish,
      wallMs: 0,
      parts: [],
      strip: [],
      spend: null,
      notPlaced: null,
      ferrets: [],
      ferretsTotal: 0,
      notes: [],
      status: 'partial',
    };
    const box = await open(daemon([bare]).client);
    expect(box.querySelector('[role="status"]')?.textContent).toContain('Still reading');
    expect(box.querySelector('.fy-wish__strip')).toBeNull();
    expect(box.textContent).not.toContain('What it cost');
    expect(box.textContent).not.toContain('Who worked on it');
  });
});

describe('the words', () => {
  test('lengths', () => {
    expect([0, 400, 40_000, 8 * 60_000, 97 * 60_000, 5 * HOUR, 24 * HOUR, 52 * HOUR].map(lengthText)).toEqual([
      '0 s',
      'under 1 s',
      '40 s',
      '8 min',
      '1 h 37 min',
      '5 h',
      '1 day',
      '2 days 4 h',
    ]);
  });
  test('tokens, money, times and shares; what is not known is never 0', () => {
    expect([912, 9_100, 168_000, 1_750_000, 20_300_000].map(tokensText)).toEqual([
      '912',
      '9.1k',
      '168k',
      '1.75M',
      '20.3M',
    ]);
    expect(moneyText(null)).toBe('not known');
    expect(moneyText({ usdMicros: null, why: 'x' })).toBe('not known');
    expect(moneyText({ usdMicros: 0 })).toBe('$0.00');
    expect(closedLine({ wallMs: HOUR, spend: null })).toBe('1 h, cost not known');
    expect(moneyText({ usdMicros: 5 })).toBe('under $0.01');
    expect([1, 2, 5].map(timesText)).toEqual(['once', 'twice', '5 times']);
    expect([
      shareText(0, 10),
      shareText(1, 0),
      shareText(1, 1_000),
      shareText(999, 1_000),
      shareText(1, 4),
      shareText(4, 4),
    ]).toEqual(['', '', 'under 1%', 'over 99%', '25%', '100%']);
  });
  test('from when to when, however it ended', () => {
    const line = (kind: Wish['end']['kind'], from: Wish['start']['from'] = 'words') =>
      spanLine({ start: { at: 'A', from }, end: { at: 'B', kind } }, at => at);
    expect(line('yes')).toBe('From your words, A, to your yes, B.');
    expect(line('done', 'task')).toBe('From when the task was made, A, until it was done, B.');
    expect(line('dropped')).toBe('From your words, A, until it was dropped, B.');
    expect(line('built')).toBe('From your words, A, so far. It is built and has no yes from you yet.');
    expect(line('open')).toBe('From your words, A, so far. It is still at work.');
  });
  test('whether it came back', () => {
    const back = (cameBack: number, planReplaced: number, kind: Wish['end']['kind']) =>
      backLine({ cameBack, planReplaced, end: { at: 'B', kind } });
    expect(back(0, 0, 'open')).toBe('');
    expect(back(0, 1, 'open')).toBe('Its plan was replaced once.');
    expect(back(0, 0, 'yes')).toBe('It never came back.');
    expect(back(1, 0, 'open')).toBe('It came back once after it was built.');
  });
  test('every part has a word of its own', () => {
    expect(new Set(WISH_PARTS.map(part => PART_LOOKS[part].word)).size).toBe(WISH_PARTS.length);
  });
});
