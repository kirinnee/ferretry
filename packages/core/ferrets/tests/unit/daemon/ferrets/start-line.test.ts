import { describe, expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import {
  AGENT_ORIGIN,
  DAEMON_ORIGIN,
  type FerretWaiting,
  PERSON_ORIGIN,
  type StartRequest,
} from '../../../../contract/index.ts';
import { QueuedStartSchema, type QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import {
  lineWords,
  queueableFor,
  queuedOf,
  requestOf,
  StartLine,
  START_LINE_MAX,
  waitingForOf,
} from '../../../../daemon/lib/ferrets/start-line.ts';

const hold = (reason: MachineHold['reason'], holdStarts = true): MachineHold => ({
  reason,
  holdStarts,
  shedOptional: holdStarts,
});
const ASK: StartRequest = { folder: '/work', by: 'ferret', prompt: 'brief', parent: ferretId('lead') };

function queued(since: string, parent?: string): QueuedStart {
  return {
    since: since as QueuedStart['since'],
    waitingFor: 'memory',
    name: 'kid',
    origin: AGENT_ORIGIN,
    request: { folder: '/work', by: 'ferret', ...(parent === undefined ? {} : { parent: ferretId(parent) }) },
  };
}

function lineOver(files = new Map<string, QueuedStart>(), max?: number) {
  const shown = new Map<string, FerretWaiting | undefined>();
  const line = new StartLine({
    save: async (ferret, document) => {
      files.set(ferret, document);
    },
    read: async ferret => files.get(ferret),
    remove: async ferret => {
      files.delete(ferret);
    },
    show: (ferret, waiting) => {
      shown.set(ferret, waiting);
    },
    now: () => T0,
    ...(max === undefined ? {} : { max }),
  });
  return { line, files, shown };
}

describe('the words a waiting ferret shows', () => {
  test.each([
    ['memory', 0, 'waiting for memory: you are next'],
    ['memory', 2, 'waiting for memory: 2 ahead of you'],
    ['disk', 1, 'waiting for disk space: 1 ahead of you'],
    ['load', 3, 'waiting for the machine to be less busy: 3 ahead of you'],
    ['daemon', 0, 'waiting for Ferretry to free its memory: you are next'],
    ['delay', 4, 'waiting for the machine to catch up: 4 ahead of you'],
  ] as const)('%s with %i ahead says %s', (waitingFor, ahead, words) => {
    expect(lineWords(waitingFor, ahead)).toBe(words);
  });

  test("what it waits for is the machine's own hold reason, and a hold that is off or unnamed waits for nothing", () => {
    expect(waitingForOf(hold('memory'))).toBe('memory');
    expect(waitingForOf(hold('disk'))).toBe('disk');
    expect(waitingForOf(hold('daemon-memory'))).toBe('daemon');
    expect(waitingForOf(hold('load'))).toBe('load');
    expect(waitingForOf(hold('delay'))).toBe('delay');
    expect(waitingForOf(hold('healthy', false))).toBeUndefined();
    expect(waitingForOf(hold('unknown'))).toBeUndefined();
    expect(waitingForOf(undefined)).toBeUndefined();
  });
});

describe('who may wait', () => {
  const room = { admits: () => true };
  const read = () => hold('memory');
  test("an agent helper held by the machine waits; the word is the hold's", () => {
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, room, read)).toBe('memory');
    expect(queueableFor({ ...ASK, by: 'pack' }, AGENT_ORIGIN, {}, room, () => hold('disk'))).toBe('disk');
  });
  test.each([
    ['a person', ASK, PERSON_ORIGIN],
    ['the daemon', ASK, DAEMON_ORIGIN],
    ['the Warden', { ...ASK, by: 'warden' as const }, AGENT_ORIGIN],
    ['a loop', { ...ASK, by: 'loop' as const }, AGENT_ORIGIN],
    ['the board', { ...ASK, by: 'board' as const }, AGENT_ORIGIN],
    ['an owner-by start', { ...ASK, by: 'owner' as const }, AGENT_ORIGIN],
  ])("%s keeps today's refusal", (_who, request, origin) => {
    expect(queueableFor(request, origin, {}, room, read)).toBeUndefined();
  });
  test('a start with a staged conversation, on a linked machine or with a linked authority does not wait', () => {
    const packed = { bytes: new Uint8Array(), relPath: 'x.jsonl' };
    expect(queueableFor({ ...ASK, relocated: packed }, AGENT_ORIGIN, {}, room, read)).toBeUndefined();
    expect(queueableFor({ ...ASK, machine: 'other' }, AGENT_ORIGIN, {}, room, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, { linked: {} as never }, room, read)).toBeUndefined();
  });
  test('no line, a full line, a hold that is off and a hold that cannot be read all mean no waiting', () => {
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, undefined, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, { admits: () => false }, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, room, () => hold('healthy', false))).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, room, undefined)).toBeUndefined();
    expect(
      queueableFor(ASK, AGENT_ORIGIN, {}, room, () => {
        throw new Error('unreadable');
      }),
    ).toBeUndefined();
  });
});

describe('what a waiting start keeps', () => {
  test('its request as decided, never a detach, a machine or a staged conversation; and it round-trips the stored schema', () => {
    const doc = queuedOf(
      'nova',
      { ...ASK, detach: true, options: { label: 'x' } },
      AGENT_ORIGIN,
      { notInWardenTree: true },
      'memory',
      T0,
      'fast was dropped',
    );
    expect(doc).toMatchObject({
      name: 'nova',
      waitingFor: 'memory',
      notice: 'fast was dropped',
      notInWardenTree: true,
      request: { prompt: 'brief', options: { label: 'x' } },
    });
    expect('detach' in doc.request).toBe(false);
    expect(QueuedStartSchema.safeParse(doc).success).toBe(true);
    expect(requestOf(doc)).toMatchObject({ folder: '/work', by: 'ferret' });
  });
});

describe('the line itself', () => {
  test('an empty line says nothing waits', () => {
    expect(lineOver().line.summary()).toEqual({ count: 0 });
  });

  test('first come, first served, with the words and the place of each', async () => {
    const { line, shown, files } = lineOver();
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    expect(line.next()).toBe(ferretId('a'));
    expect(line.ahead(ferretId('b'))).toBe(1);
    expect(shown.get(ferretId('b'))?.condition).toBe('waiting for memory: 1 ahead of you');
    expect(files.size).toBe(2);
    expect(line.summary()).toMatchObject({ count: 2, waitingFor: 'memory', since: '2026-12-22T10:00:00.000Z' });
  });

  test('leaving moves everyone behind up and clears the words; the file goes only at finish', async () => {
    const { line, shown, files } = lineOver();
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    const left = line.leave(ferretId('a'));
    expect(left).toMatchObject({ waitingFor: 'memory', since: '2026-12-22T10:00:00.000Z' });
    expect(shown.get(ferretId('a'))).toBeUndefined();
    expect(shown.get(ferretId('b'))?.condition).toBe('waiting for memory: you are next');
    expect(files.has('a')).toBe(true);
    await line.finish(ferretId('a'));
    expect(files.has('a')).toBe(false);
    expect(line.leave(ferretId('a'))).toBeUndefined();
  });

  test('a start whose request cannot be written is not in the line', async () => {
    const line = new StartLine({
      save: async () => {
        throw new Error('disk full');
      },
      read: async () => undefined,
      remove: async () => {},
      show: () => {},
      now: () => T0,
    });
    await expect(line.hold(ferretId('a'), queued(T0))).rejects.toThrow('disk full');
    expect(line.size()).toBe(0);
  });

  test('the line has a bound', async () => {
    expect(START_LINE_MAX).toBe(200);
    const { line } = lineOver(new Map(), 1);
    expect(line.admits()).toBe(true);
    await line.hold(ferretId('a'), queued(T0));
    expect(line.admits()).toBe(false);
  });

  test("a lead's waiting helpers and the leads that waiting helpers name", async () => {
    const { line } = lineOver();
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z', 'lead1'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    await line.hold(ferretId('c'), queued('2026-12-22T10:02:00.000Z', 'lead1'));
    expect(line.ofLead(ferretId('lead1'))).toEqual([ferretId('a'), ferretId('c')]);
    expect(line.led()).toEqual([
      { id: ferretId('a'), parent: ferretId('lead1') },
      { id: ferretId('c'), parent: ferretId('lead1') },
    ]);
  });

  test('a restart rebuilds the line oldest first from the files, takes none that has no file, and releases nothing', async () => {
    const files = new Map<string, QueuedStart>([
      ['late', queued('2026-12-22T10:05:00.000Z')],
      ['early', queued('2026-12-22T10:01:00.000Z')],
    ]);
    const { line, shown } = lineOver(files);
    const took = await line.rebuild([ferretId('late'), ferretId('nofile'), ferretId('early')]);
    expect(took).toEqual([ferretId('early'), ferretId('late')]);
    expect(line.next()).toBe(ferretId('early'));
    expect(shown.get(ferretId('late'))?.condition).toBe('waiting for memory: 1 ahead of you');
    // a second rebuild never doubles anyone
    await line.rebuild([ferretId('early'), ferretId('late')]);
    expect(line.size()).toBe(2);
  });
});
