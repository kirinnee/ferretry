import { describe, expect, test } from 'bun:test';
import type { AskId as AgendaId, AskRow } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { askBuzzPath, type BuzzRecord } from '../../../contract/index.ts';
import type { AccessBuzzApi } from '../../../contract/others.ts';
import { stopBuzzAsks, stopBuzzKey, stopBuzzWords, waitingOnOwner } from '../../../daemon/lib/buzz-policy.ts';
import { type BuzzLedger, BuzzService } from '../../../daemon/lib/buzz-service.ts';
import { raiseAsk } from './support.ts';

class MemoryLedger implements BuzzLedger {
  readonly records: BuzzRecord[] = [];
  async has(key: string) {
    return this.records.some(record => record.key === key);
  }
  async append(record: BuzzRecord) {
    this.records.push(record);
  }
  async forFerret(ferret: string) {
    return this.records.filter(record => record.ferret === ferret);
  }
}

const WORDS = {
  tag: 'agenda-f1:A1',
  title: 'f1 is stopped · 1 needs you',
  body: 'Do it',
  url: '/ferrets/f1/chat?ask=A1',
};

function world(options: { reaches?: number; access?: boolean; ledger?: MemoryLedger } = {}) {
  const sent: Array<Parameters<AccessBuzzApi['buzz']>[0]> = [];
  const warned: string[] = [];
  const buzzed: string[] = [];
  const ledger = options.ledger ?? new MemoryLedger();
  const access: AccessBuzzApi = {
    buzz: async message => {
      sent.push(message);
      if (options.reaches === -1) throw new Error('push refused');
      return options.reaches ?? 2;
    },
  };
  const service = new BuzzService({
    ledger,
    access: () => (options.access === false ? undefined : access),
    now: () => instantFromEpochMs(1_794_052_800_000),
    buzzed: key => buzzed.push(key),
    warn: message => warned.push(message),
  });
  return { service, sent, warned, buzzed, ledger };
}

describe('BuzzService', () => {
  test('buzzes a moment once, and records who it reached', async () => {
    const { service, sent, ledger } = world({ reaches: 2 });
    expect(await service.buzz('stop:f1:t1', 'stopped', WORDS, { ferret: 'f1' })).toBe(true);
    expect(await service.buzz('stop:f1:t1', 'stopped', WORDS, { ferret: 'f1' })).toBe(false);
    expect(sent).toHaveLength(1);
    expect(ledger.records).toHaveLength(1);
    expect(ledger.records[0]).toMatchObject({
      format: 1,
      key: 'stop:f1:t1',
      kind: 'stopped',
      enrolled: 2,
      ferret: 'f1',
    });
  });

  test('never buzzes a moment twice after a restart: the ledger remembers', async () => {
    const first = world();
    await first.service.buzz('ask:f1:A1', 'notice', WORDS, { ferret: 'f1', ask: 'A1' });
    const second = world({ ledger: first.ledger });
    expect(await second.service.buzz('ask:f1:A1', 'notice', WORDS)).toBe(false);
    expect(second.sent).toHaveLength(0);
  });

  test('two callers racing on one key buzz once', async () => {
    const { service, sent } = world();
    const results = await Promise.all([service.buzz('k', 'notice', WORDS), service.buzz('k', 'notice', WORDS)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  test('with no Access nothing is sent and nothing is recorded, so the moment can still buzz later', async () => {
    const off = world({ access: false });
    expect(await off.service.buzz('k', 'notice', WORDS)).toBe(false);
    expect(off.ledger.records).toHaveLength(0);
  });

  test('a push that reaches nobody is recorded and says false', async () => {
    const { service, ledger } = world({ reaches: 0 });
    expect(await service.buzz('k', 'notice', WORDS)).toBe(false);
    expect(ledger.records[0]?.enrolled).toBe(0);
  });

  test('a failing push is said and swallowed: buzzing is total', async () => {
    const { service, warned, ledger } = world({ reaches: -1 });
    expect(await service.buzz('k', 'notice', WORDS)).toBe(false);
    expect(warned[0]).toMatch(/push refused/u);
    expect(ledger.records).toHaveLength(0);
  });

  test('says each buzz that went out, by key, with no words', async () => {
    const { service, buzzed } = world();
    await service.buzz('k1', 'deadline', WORDS);
    expect(buzzed).toEqual(['k1']);
  });
});

/** An open ask row waiting on the owner, the way `find` returns it. */
const row = (id: string, over: Partial<AskRow> = {}): AskRow =>
  ({
    id,
    ref: `^${id}`,
    type: 'task',
    state: 'open',
    title: `Ask ${id}`,
    urgency: 1,
    waiting: 'owner',
    about: { kind: 'ferret', ref: 'f1' },
    from: 'f1',
    raisedBy: 'agent',
    at: '2026-11-07T10:00:00.000Z',
    ...over,
  }) as AskRow;

describe('buzz policy: what a ferret that works by itself needs itself does not buzz at its stop', () => {
  const need = (id: string, over: Partial<AskRow>) => row(id, { raiser: 'vault', ...over });
  const mine = [
    need('A1', { type: 'input', title: 'a value' }),
    need('A2', { type: 'task', raiser: 'accounts', title: 'a phone approval' }),
    need('A3', { type: 'task', raiser: 'asks', raisedBy: 'daemon', title: 'Ferretry’s own item' }),
    // an ask it raised ITSELF, one that was open before the rule too: a ferret that works by itself sends no notifications
    row('A6', { raiser: 'f1', title: 'its own old ask' }),
  ];
  const holds = [
    row('A4', { raiser: 'harness', raisedBy: 'daemon', title: 'a permission prompt', harnessPrompt: true }),
    row('A5', { raiser: 'warden', raisedBy: 'daemon', title: 'a spend limit' }),
  ];

  test('a ferret the rule refuses keeps no buzz for its own needs, and keeps every program hold', () => {
    expect(stopBuzzAsks([...mine, ...holds], true).map(ask => ask.title)).toEqual([
      'a permission prompt',
      'a spend limit',
    ]);
  });

  test('the owner’s own ferret keeps every buzz it had, and a stop of only its own needs buzzes nothing', () => {
    expect(stopBuzzAsks([...mine, ...holds], false)).toHaveLength(6);
    expect(waitingOnOwner(stopBuzzAsks(mine, true))).toEqual([]);
  });
});

describe('buzz policy', () => {
  test('the stop waits on tasks, not notices or a task’s own asks, urgent first, then oldest', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'e1', { title: 'older' });
    await raiseAsk(store, 'f1', 'e2', { kind: 'notice' });
    const { rows: items } = await store.view('f1').find({ in: 'ferret:f1', state: ['open'] });
    expect(waitingOnOwner(items).map(ask => ask.title)).toEqual(['older']);

    const [older] = items.filter(ask => ask.title === 'older');
    const cardAsk = {
      ...(older as AskRow),
      id: 'A8',
      about: { kind: 'task', ref: 'F12' },
      raisedBy: 'daemon',
    } as AskRow;
    expect(waitingOnOwner([...items, cardAsk]).map(ask => ask.title)).toEqual(['older']);
    // M2: a ferret's OWN ask that names a task is the ferret's, so it still waits for the stop.
    const agentOnTask = { ...cardAsk, id: 'A10', raisedBy: 'agent' } as AskRow;
    expect(waitingOnOwner([...items, agentOnTask]).map(ask => ask.title)).toEqual(['older', 'older']);

    const urgent = { ...(older as AskRow), id: 'A9' as AgendaId, urgency: 3 } as AskRow;
    expect(waitingOnOwner([...items, urgent])[0]?.id as string).toBe('A9');
  });

  test('an ask waiting on its ferret, a snoozed one or a closed one is not waiting on the owner', () => {
    const asks = [
      row('A1'),
      row('A2', { waiting: 'ferret' }),
      row('A3', { waiting: 'snoozed', snoozedUntil: '2026-11-08T10:00:00.000Z' }),
      row('A4', { state: 'answered' }),
    ];
    expect(waitingOnOwner(asks).map(ask => ask.id as string)).toEqual(['A1']);
  });

  test('the same urgency is oldest first', () => {
    const asks = [row('A1', { at: '2026-11-07T12:00:00.000Z' }), row('A2', { at: '2026-11-07T09:00:00.000Z' })];
    expect(waitingOnOwner(asks).map(ask => ask.id as string)).toEqual(['A2', 'A1']);
  });

  test('a machine ask (no ferret, or the machine agenda) opens the Agenda page AT the ask, never /ferrets//chat', () => {
    expect(askBuzzPath('', 'A12' as AgendaId)).toBe('/agenda?ask=A12');
    expect(askBuzzPath('machine-agenda', 'A12' as AgendaId)).toBe('/agenda?ask=A12');
    expect(askBuzzPath('f1', 'A12' as AgendaId)).toBe('/ferrets/f1/chat?ask=A12');
  });

  test('a stop whose first ask is a Request opens the Requests modal on the machine’s home', () => {
    const request = row('A4', { title: 'A code is needed', type: 'input' });
    expect(stopBuzzWords('f1', 'build-bot', [request], '1').url).toBe('/?ask=A4');
  });

  test('W0-5b a stop whose first ask is a Request says only the plain Request words: no ferret, no Request words', () => {
    const request = row('A4', { title: 'Code for ClickUp (a@gmail.com)', type: 'input' });
    const later = row('A5', { title: 'Pick a colour' });
    for (const waiting of [[request], [request, later]] as const) {
      const words = stopBuzzWords('f1', 'build-bot', waiting, '1700000000000');
      expect(words.title).toBe('A ferret needs your approval');
      expect(words.body).toBe('Tap to open it in Ferretry.');
      expect(words.kind).toBe('request');
      expect(`${words.title} ${words.body}`).not.toMatch(/build-bot|ClickUp|stopped|need you/u);
      expect(words.url).toBe('/?ask=A4');
      expect(words.tag).toBe('agenda-f1');
      expect(words.eventKey).toBe('stop:f1:1700000000000');
    }
  });

  test('the buzz of a stop fits a phone with the worst input: the longest name and a count of many', () => {
    const waiting = Array.from({ length: 12 }, (_, n) =>
      row(`A${n + 1}`, { title: 'A long title '.repeat(20) }),
    ) as unknown as Parameters<typeof stopBuzzWords>[2];
    const words = stopBuzzWords('f1', 'a-ferret-with-a-very-long-name-that-goes-on', waiting, '1');
    expect(words.title.length).toBeLessThanOrEqual(40);
    expect(words.title).toEndWith(' is stopped · 12 need you');
    expect(words.body.length).toBeLessThanOrEqual(120);
    expect(words.body.endsWith('…')).toBe(true);
  });

  test('W0-5b a stop whose first ask is NOT a Request keeps its ferret title, even with a Request waiting behind it', () => {
    const first = row('A1', { title: 'Approve the plan', urgency: 3 });
    const request = row('A4', { title: 'Code for ClickUp', type: 'input' });
    const words = stopBuzzWords('f1', 'build-bot', [first, request], '1');
    expect(words.title).toBe('build-bot is stopped · 2 need you');
    expect(words.body).toBe('Approve the plan');
    expect(words.kind).toBeUndefined();
  });

  test('words a stop with the count in the title and opens the first ask', () => {
    const first = row('A1', { title: 'Approve the plan' });
    const second = row('A2', { title: 'Pick a colour' });
    expect(stopBuzzWords('f1', 'build-bot', [first, second], '1700000000000')).toEqual({
      tag: 'agenda-f1',
      title: 'build-bot is stopped · 2 need you',
      body: 'Approve the plan',
      url: '/ferrets/f1/chat?ask=A1',
      eventKey: 'stop:f1:1700000000000',
    });
    expect(stopBuzzWords('f1', 'x'.repeat(60), [first], '1').title).toMatch(/is stopped · 1 needs you$/u);
  });

  test('S6 a stop names ONE event: later stops of the same ferret share its tag but not its key, a repeat shares both', () => {
    const first = stopBuzzWords('f1', 'Review', [row('A1', { title: 'One' })], '1');
    const later = stopBuzzWords('f1', 'Review', [row('A2', { title: 'Two' })], '2');
    const again = stopBuzzWords('f1', 'Review', [row('A1', { title: 'One' })], '1');
    expect(later.tag).toBe(first.tag);
    expect(later.eventKey).not.toBe(first.eventKey);
    expect(again.eventKey).toBe(first.eventKey);
    // the key is the moment's, never the tag
    expect(first.eventKey).toBe(stopBuzzKey('f1', '1'));
    expect(first.eventKey).not.toBe(first.tag);
  });

  test('keys a stop by the instant it began', () => {
    expect(stopBuzzKey('f1', '2026-11-07T10:00:00.000Z')).toBe('stop:f1:2026-11-07T10:00:00.000Z');
  });
});
