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
  startNoteWords,
  queuedOf,
  requestOf,
  sameLaunchIdentity,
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

test('a checked launch identity matches only the same harness, runtime and login', () => {
  const identity = { harness: 'claude-code', runtime: 'r', login: 'l' };
  expect(sameLaunchIdentity(identity, { ...identity })).toBe(true);
  for (const changed of [{ harness: 'codex' }, { runtime: 'renamed' }, { login: 'other' }])
    expect(sameLaunchIdentity(identity, { ...identity, ...changed })).toBe(false);
});

describe('the words a waiting ferret shows', () => {
  test.each([
    ['memory', 0, 'waits for memory, it is next, starts by itself'],
    ['memory', 2, 'waits for memory, 2 ahead of it, starts by itself'],
    // Loops reads what is waited for back from these words (`rounds/step-failing.ts`): change them there and in its test too.
    ['disk', 1, 'waits for disk space, 1 ahead of it, starts by itself'],
    ['load', 3, 'waits for the machine to be less busy, 3 ahead of it, starts by itself'],
    ['daemon', 0, 'waits for Ferretry to free its memory, it is next, starts by itself'],
    ['delay', 4, 'waits for the machine to catch up, 4 ahead of it, starts by itself'],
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

describe('the note a sender is told for a ferret that waits', () => {
  test.each([
    ['load', 'this computer is overloaded, and starts by itself when the load falls'],
    ['memory', 'this computer is low on memory, and starts by itself when memory is free'],
    ['disk', 'this computer is low on disk space, and starts by itself when space is free'],
    ['daemon', 'Ferretry is using a lot of memory, and starts by itself when it has freed some'],
    ['delay', 'this computer is catching up, and starts by itself when it has'],
  ] as const)('a start that waits for %s says why it has not started', (waitingFor, why) => {
    expect(startNoteWords(waitingFor)).toBe(`it has not started yet: it waits because ${why}`);
  });

  test("only a ferret in the line has one, it is the line's own words, and it holds no id, path or number", async () => {
    const { line } = lineOver();
    const file: QueuedStart = { ...queued('2026-01-01T00:00:00.000Z'), waitingFor: 'load' };
    await line.hold(ferretId('kid'), file);
    const note = line.noteOf(ferretId('kid'));
    expect(note).toBe(startNoteWords('load'));
    expect(note).not.toMatch(/[0-9/]|kid/);
    expect(line.noteOf(ferretId('other'))).toBeUndefined();
  });
});

describe('who may wait', () => {
  const room = { admits: () => true, summary: () => ({ count: 0 }) };
  const waiting = (waitingFor?: 'memory' | 'disk') => ({
    admits: () => true,
    summary: () => ({ count: 1, ...(waitingFor === undefined ? {} : { waitingFor }) }),
  });
  const read = () => hold('memory');
  test("an agent helper held by the machine waits; the word is the hold's", () => {
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, room, read)).toBe('memory');
    expect(queueableFor({ ...ASK, by: 'pack' }, AGENT_ORIGIN, {}, false, room, () => hold('disk'))).toBe('disk');
  });
  test.each([
    ['a person', ASK, PERSON_ORIGIN],
    ['the daemon', ASK, DAEMON_ORIGIN],
    ['the Warden', { ...ASK, by: 'warden' as const }, AGENT_ORIGIN],
    ['a loop', { ...ASK, by: 'loop' as const }, AGENT_ORIGIN],
    ['the board', { ...ASK, by: 'board' as const }, AGENT_ORIGIN],
    ['an owner-by start', { ...ASK, by: 'owner' as const }, AGENT_ORIGIN],
  ])("%s keeps today's refusal", (_who, request, origin) => {
    expect(queueableFor(request, origin, {}, false, room, read)).toBeUndefined();
  });
  test('a loop that asks for it stands in the line; nobody else gets a place by asking', () => {
    expect(queueableFor({ ...ASK, by: 'loop', mayWait: true }, AGENT_ORIGIN, {}, false, room, read)).toBe('memory');
    expect(queueableFor({ ...ASK, by: 'warden', mayWait: true }, AGENT_ORIGIN, {}, false, room, read)).toBeUndefined();
    expect(queueableFor({ ...ASK, by: 'loop', mayWait: true }, PERSON_ORIGIN, {}, false, room, read)).toBeUndefined();
  });
  test('a start with a staged conversation, on a linked machine or with a linked authority does not wait', () => {
    const packed = { bytes: new Uint8Array(), relPath: 'x.jsonl' };
    expect(queueableFor({ ...ASK, relocated: packed }, AGENT_ORIGIN, {}, false, room, read)).toBeUndefined();
    expect(queueableFor({ ...ASK, machine: 'other' }, AGENT_ORIGIN, {}, false, room, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, { linked: {} as never }, false, room, read)).toBeUndefined();
  });
  test('first come, first served: while anyone waits, a new start waits too even with room, saying what the head of the line waits for', () => {
    const open = () => hold('healthy', false);
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, waiting('disk'), open)).toBe('disk');
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, waiting('disk'), undefined)).toBe('disk');
    // a hold that is on names its own reason; an empty line with room does not wait
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, waiting('disk'), read)).toBe('memory');
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, room, open)).toBeUndefined();
  });
  test('a replayed start (a retry of the same request) never waits', () => {
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, true, room, read)).toBeUndefined();
  });
  test('no line, a full line, a hold that is off and a hold that cannot be read all mean no waiting', () => {
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, undefined, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, { ...room, admits: () => false }, read)).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, room, () => hold('healthy', false))).toBeUndefined();
    expect(queueableFor(ASK, AGENT_ORIGIN, {}, false, room, undefined)).toBeUndefined();
    expect(
      queueableFor(ASK, AGENT_ORIGIN, {}, false, room, () => {
        throw new Error('unreadable');
      }),
    ).toBeUndefined();
  });
});

describe('what a waiting start keeps', () => {
  test('its request as decided, never a detach, a machine or a staged conversation; and it round-trips the stored schema', () => {
    const doc = queuedOf(
      'nova',
      { ...ASK, detach: true, mayWait: true, options: { label: 'x' } },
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
    expect('mayWait' in doc.request).toBe(false);
    expect(QueuedStartSchema.safeParse(doc).success).toBe(true);
    expect(requestOf(doc)).toMatchObject({ folder: '/work', by: 'ferret' });
    expect(requestOf(doc, { harness: 'codex', runtime: 'stable-runtime', login: 'login' })).toMatchObject({
      harness: 'codex',
      runtime: 'stable-runtime',
      login: 'login',
      folder: '/work',
      by: 'ferret',
    });
    const direct = requestOf(
      { ...doc, request: { ...doc.request, runtime: 'old-alias', login: 'old-login' } },
      { harness: 'claude-code' },
    );
    expect(direct.runtime).toBeUndefined();
    expect(direct.login).toBeUndefined();
  });
});

describe('the line itself', () => {
  test('an empty line says nothing waits', () => {
    const { line } = lineOver();
    expect(line.summary()).toEqual({ count: 0 });
    expect(line.release(ferretId('absent'))).toBeUndefined();
    expect(line.has(ferretId('absent'))).toBe(false);
  });

  test('first come, first served, with the words and the place of each', async () => {
    const { line, shown, files } = lineOver();
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    expect(line.next()).toBe(ferretId('a'));
    expect(line.ahead(ferretId('b'))).toBe(1);
    expect(shown.get(ferretId('b'))?.condition).toBe('waits for memory, 1 ahead of it, starts by itself');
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
    expect(shown.get(ferretId('b'))?.condition).toBe('waits for memory, it is next, starts by itself');
    expect(files.has('a')).toBe(true);
    await line.finish(ferretId('a'));
    expect(files.has('a')).toBe(false);
    expect(line.leave(ferretId('a'))).toBeUndefined();
  });

  test('the whole line stays in order of when each began waiting: a start that queued before the first look sits among the restored ones, and no id is added twice', async () => {
    const files = new Map<string, QueuedStart>([
      ['old', queued('2026-12-22T10:00:00.000Z')],
      ['new', queued('2026-12-22T10:09:00.000Z')],
    ]);
    const { line } = lineOver(files);
    await line.hold(ferretId('mid'), queued('2026-12-22T10:05:00.000Z'));
    const { took } = await line.rebuild([ferretId('mid'), ferretId('new'), ferretId('old'), ferretId('old')]);
    expect(took).toEqual([ferretId('old'), ferretId('new')]);
    expect(line.entries().map(each => each.id)).toEqual([ferretId('old'), ferretId('mid'), ferretId('new')]);
    expect(line.size()).toBe(3);
  });

  test('two starts in the same instant keep the order they came in, even across a rebuild', async () => {
    const { line } = lineOver();
    await line.hold(ferretId('zeta'), queued('2026-12-22T10:00:00.000Z'));
    await line.hold(ferretId('alpha'), queued('2026-12-22T10:00:00.000Z'));
    await line.rebuild([]);
    expect(line.entries().map(each => each.id)).toEqual([ferretId('zeta'), ferretId('alpha')]);
  });

  test('a request file that cannot be read is reported, never put in the line', async () => {
    const line = new StartLine({
      save: async () => {},
      read: async () => {
        throw new Error('damaged');
      },
      remove: async () => {},
      show: () => {},
      now: () => T0,
    });
    expect(await line.rebuild([ferretId('bad')])).toEqual({ took: [], unreadable: [ferretId('bad')] });
    expect(line.size()).toBe(0);
  });

  test('a cancel takes it out of the line and tells who was waiting; a leave does not', async () => {
    const cancelled: string[] = [];
    const line = new StartLine({
      save: async () => {},
      read: async () => undefined,
      remove: async () => {},
      show: () => {},
      now: () => T0,
      cancelled: (ferret, left) => void cancelled.push(`${ferret}:${left.waitingFor}`),
    });
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z', 'lead1'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    expect(line.cancel(ferretId('a'))).toMatchObject({ waitingFor: 'memory' });
    expect(line.leave(ferretId('b'))).toBeDefined();
    expect(line.cancel(ferretId('a'))).toBeUndefined();
    expect(cancelled).toEqual(['a:memory']);
    expect(line.entries()).toEqual([]);
  });

  test('entries name every waiting ferret with when it began to wait and its lead when it has one', async () => {
    const { line } = lineOver();
    await line.hold(ferretId('a'), queued('2026-12-22T10:00:00.000Z', 'lead1'));
    await line.hold(ferretId('b'), queued('2026-12-22T10:01:00.000Z'));
    expect(line.entries()).toEqual([
      { id: ferretId('a'), since: '2026-12-22T10:00:00.000Z', parent: ferretId('lead1') },
      { id: ferretId('b'), since: '2026-12-22T10:01:00.000Z' },
    ]);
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
    const { took, unreadable } = await line.rebuild([ferretId('late'), ferretId('nofile'), ferretId('early')]);
    expect(took).toEqual([ferretId('early'), ferretId('late')]);
    expect(unreadable).toEqual([]);
    expect(line.next()).toBe(ferretId('early'));
    expect(shown.get(ferretId('late'))?.condition).toBe('waits for memory, 1 ahead of it, starts by itself');
    // a second rebuild never doubles anyone
    await line.rebuild([ferretId('early'), ferretId('late')]);
    expect(line.size()).toBe(2);
  });
});
