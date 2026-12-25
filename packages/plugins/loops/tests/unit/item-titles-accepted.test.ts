/**
 * Every item Loops raises for the owner, with a task title of 120 letters, through a store that checks the words as the real one does: an
 * item with a title over 50 letters is REFUSED and then nobody is told (a hand-made fake that takes everything hides that).
 */
import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import {
  moneyAgentsUnreadStopSentence,
  moneyInnerAgentsStopSentence,
  moneyPriceListStopSentence,
  moneySettingsStopSentence,
  moneySettledStopSentence,
  moneyStopSentence,
} from '../../contract/money-words.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { settingsItem } from '../../daemon/lib/items/settings-item.ts';
import {
  heldItemTitle,
  leadGoneContext,
  leadGoneTitle,
  leadGoneWhy,
  watchItemTitle,
} from '../../daemon/lib/items/texts.ts';
import { BLIND_STOP_SENTENCE, BLIND_TITLE } from '../../daemon/lib/rounds/money-blind.ts';
import type { MoneyStop } from '../../daemon/lib/rounds/money-store.ts';

const LONG = 'Invented task with a very long title '.repeat(4).slice(0, 120);
const FILE = 'loops.yaml';
const names = ['peggie', 'wren'];

const stop = (key: string, runs: number, patch: Partial<MoneyStop>): MoneyStop => ({
  key,
  scope: 'run',
  subject: 'invented',
  dayStart: 0,
  sentence: moneyStopSentence('run', 3.1, 3),
  at: 1_000,
  runs: Array.from({ length: runs }, (_, at) => ({
    task: `F${String(12 + at)}`,
    generation: 1,
    folder: '/work/example',
    title: LONG,
  })),
  resetsAtMs: 2_000,
  timeZone: 'America/Los_Angeles',
  ...patch,
});
const amount = (
  scope: 'run' | 'task-day' | 'project-day' | 'machine-day',
  usedUsd: number,
  limitUsd: number,
): Partial<MoneyStop> => ({
  scope,
  usedUsd,
  limitUsd,
  setBy: 'project',
  sentence: moneyStopSentence(scope, usedUsd, limitUsd),
});
const unknown = (because: MoneyStop['because'], sentence: string): Partial<MoneyStop> => ({
  scope: 'unknown',
  sentence,
  ...(because === undefined ? {} : { because }),
});
const KINDS: Readonly<Record<string, Partial<MoneyStop>>> = {
  run: amount('run', 3.1, 3),
  'run, too little left': amount('run', 2.4, 3),
  'run, set by the spec': { ...amount('run', 3.1, 3), setBy: 'spec' },
  'task day': amount('task-day', 5.2, 5),
  'project day': amount('project-day', 20.4, 20),
  'project day, too little left': amount('project-day', 19.4, 20),
  'machine day': amount('machine-day', 1050.5, 1050),
  'spend unread': unknown(
    undefined,
    'Stopped because spend could not be read for five minutes. Usage’s day and spend could not be read.',
  ),
  'price list': unknown('price-list', moneyPriceListStopSentence(names)),
  'agents of its own': unknown('inner-agents', moneyInnerAgentsStopSentence(names)),
  'agent files unread': unknown('agents-unread', moneyAgentsUnreadStopSentence(names)),
  'new conversation': unknown('earlier-conversation', moneySettledStopSentence(names)),
  settings: unknown('settings', moneySettingsStopSentence(FILE)),
  'damaged stop': { ...unknown(undefined, 'This stop could not be read.'), damaged: true },
};

/** The longest key a stop can have (a project is a UUID or "unfiled"): it stands in the request id too, which holds 128 characters. */
const PROJECT = '0b8f4c52-1f6e-4d0a-9c3b-5a7e2d1f0a11';
const keyOf = (kind: string): string =>
  `project-day:${PROJECT}:1766620800000:5d2c9e70-3b41-4a86-8f0d-0000000000${String(10 + Object.keys(KINDS).indexOf(kind))}`;

for (const runs of [1, 3])
  test(`every money stop of ${String(runs)} task${runs > 1 ? 's' : ''} is an item Asks accepts`, async () => {
    const store = new StubAsksV2Store();
    const refused: string[] = [];
    const items = moneyItems({
      asks: () => store.view('loops'),
      displayZone: () => 'America/Los_Angeles',
      recoveryPending: async () => true,
      warn: (_what, detail) => void refused.push(detail.error ?? ''),
    });
    await items.reconcile(Object.entries(KINDS).map(([kind, patch]) => stop(keyOf(kind), runs, patch)));
    expect(refused).toEqual([]);
    expect([...store.raiseKeys.keys()].map(key => key.slice(key.indexOf('loops.money:'))).sort()).toEqual(
      Object.keys(KINDS)
        .map(kind => `loops.money:${keyOf(kind)}`)
        .sort(),
    );
  });

test('the item of a settings file that cannot be read is accepted', async () => {
  const store = new StubAsksV2Store();
  const refused: string[] = [];
  const files = [FILE, `loop-projects/${'invented-project-'.repeat(5)}x.yaml`];
  await settingsItem({
    asks: () => store.view('loops'),
    warn: (_what, detail) => void refused.push(detail.error ?? ''),
    broken: () => true,
  })(files);
  expect(refused).toEqual([]);
  expect(store.asks.size).toBe(2);
});

test('the items raised without a stop: could not save, the lead is gone, a stopped loop, a watch', async () => {
  const asks = new StubAsksV2Store().view('loops');
  const raised = [
    { title: BLIND_TITLE, why: BLIND_STOP_SENTENCE, context: 'Every ferret that works for a loop was stopped.' },
    { title: leadGoneTitle('F12', LONG), why: leadGoneWhy(), context: leadGoneContext('F12') },
    { title: leadGoneTitle('F12', undefined), why: leadGoneWhy(), context: leadGoneContext('F12') },
    {
      title: heldItemTitle({ task: 'F12345', round: 0, words: '', taskTitle: LONG }),
      why: 'Nothing goes on until you choose.',
      context: 'Invented.',
    },
    {
      title: heldItemTitle({ task: 'F12345', round: 123, words: '', taskTitle: LONG }),
      why: 'Nothing goes on until you choose.',
      context: 'Invented.',
    },
    { title: watchItemTitle('F12345'), why: 'It starts when you approve it.', context: 'Invented.' },
  ];
  for (const [at, words] of raised.entries()) {
    expect(words.title.length, words.title).toBeLessThanOrEqual(NOTICE_TITLE_LENGTH);
    await asks.raise(
      { kind: 'reply', ...words, urgency: 2, raisedBy: 'daemon' },
      { requestId: `invented-${String(at)}`, raiseKey: `loops.invented:${String(at)}` },
    );
  }
});
