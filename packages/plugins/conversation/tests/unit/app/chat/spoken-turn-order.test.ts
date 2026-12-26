import { describe, expect, test } from 'bun:test';
import { createReader } from '../../../../../voice/contract/index.ts';
import { isCutOnlyTurn, splitVoice } from '../../../../contract/index.ts';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import { type HeldDraft, withDraft } from '../../../../app/chat/reply-draft.ts';
import { readSendAnchors, writeSendAnchors } from '../../../../app/chat/send-anchors.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { hideWaiting } from '../../../../app/chat/waiting-fold.ts';
import { joinQueue } from '../../../../app/queue/send-queue.ts';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import { rowSlotEntry } from '../../../../app/chat/row-slots.tsx';

/** V5: the owner's spoken turn precedes its reply; harness and acceptance clocks never decide its position. */
const T0 = Date.parse('2026-12-17T10:00:00.000Z');
const iso = (offset: number): string => new Date(T0 + offset).toISOString();
const spoken = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'stream-1:3',
  acceptedAt: iso(0),
  message: '(voice) check the logs',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});
const row = (id: string, kind: TranscriptEntry['kind'], text = id, at = T0): TranscriptEntry => ({
  id,
  kind,
  text,
  at,
});
const ids = (rows: readonly TranscriptEntry[]): string[] => rows.map(entry => entry.id);
const ledgerId = 'send:stream-1:3';
const old = row('old', 'user', 'old', T0 - 60_000);
const reply = row('reply', 'assistant');
const held = (overrides: Partial<LedgerSendRecord> = {}) =>
  spoken({ fate: 'queued', path: 'native-inline', ...overrides });
const delivered = (overrides: Partial<LedgerSendRecord> = {}) =>
  spoken({
    fate: 'delivered',
    fateAt: iso(9_000),
    evidence: { key: 'echoB', observedAt: iso(9_000) },
    ...overrides,
  });
const scenario = () => {
  let memory = emptyDrawMemory();
  return {
    draw(entries: readonly TranscriptEntry[], sends: readonly LedgerSendRecord[] = [], draft: HeldDraft | null = null) {
      const actual = drawConversation(entries, sends, draft, memory, T0 + 10_000);
      memory = actual.memory;
      return actual.entries;
    },
    memory: () => memory,
  };
};

describe('a direct spoken turn', () => {
  test('sits before its reply even when send and reply arrive together, and clocks disagree', () => {
    const subject = scenario();
    subject.draw([old]);
    expect(ids(subject.draw([old, { ...reply, at: T0 - 90_000 }], [spoken()]))).toEqual(['old', ledgerId, 'reply']);
  });

  test('sits before its tools and reply, keeping every previously observed row above it', () => {
    const subject = scenario();
    const prior = row('prior', 'assistant');
    subject.draw([old, prior]);
    expect(ids(subject.draw([old, prior, row('toolB', 'tool'), reply], [spoken()]))).toEqual([
      'old',
      'prior',
      ledgerId,
      'toolB',
      'reply',
    ]);
  });

  test('observing direct delivery after its reply never moves the spoken turn below that reply (R2 race 2)', () => {
    const subject = scenario();
    subject.draw([old]);
    const accepted = subject.draw([old, reply], [spoken()]);
    const before = subject.memory().anchors.get('stream-1:3');
    const actual = subject.draw([old, reply], [delivered()]);
    expect(ids(accepted)).toEqual(['old', ledgerId, 'reply']);
    expect(ids(actual)).toEqual(ids(accepted));
    expect(subject.memory().anchors.get('stream-1:3')).toBe(before);
  });

  test('two direct spoken turns keep send order before their reply', () => {
    const subject = scenario();
    subject.draw([old]);
    const second = spoken({ sendId: 'stream-1:4', acceptedAt: iso(800), message: '(voice) and the metrics' });
    expect(ids(subject.draw([old, reply], [second, spoken()]))).toEqual(['old', ledgerId, 'send:stream-1:4', 'reply']);
  });

  test('a typed message still travelling trails the conversation and the current draft', () => {
    const subject = scenario();
    subject.draw([old]);
    const typed = spoken({ sendId: 'typed', message: 'check the logs' });
    expect(ids(subject.draw([old], [typed], { id: 'A', text: 'Still working.' }))).toEqual([
      'old',
      'draft:A',
      'send:typed',
    ]);
  });

  test('a pending typed message then pending spoken message keep send order', () => {
    const subject = scenario();
    subject.draw([old]);
    const typed = held({ sendId: 'typed', message: 'waiting', acceptedAt: iso(-500) });
    expect(ids(subject.draw([old, reply], [spoken(), typed]))).toEqual(['old', 'reply', 'send:typed', ledgerId]);
  });

  test('an older pending typed row never pushes a delivered spoken turn below its reply (R2 race 1)', () => {
    const subject = scenario();
    const typed = held({ sendId: 'typed-old', message: 'waiting', acceptedAt: iso(-500) });
    subject.draw([old], [typed, spoken()]);
    expect(ids(subject.draw([old, reply], [delivered(), typed]))).toEqual(['old', ledgerId, 'reply', 'send:typed-old']);
  });

  test('a direct send behind an older pending typed row keeps its acceptance boundary through a late fate poll', () => {
    const subject = scenario();
    const typed = held({ sendId: 'typed-old', message: 'waiting', acceptedAt: iso(-500) });
    subject.draw([old], [typed, spoken()]);
    expect(ids(subject.draw([old, reply], [typed, spoken()]))).toEqual(['old', 'reply', 'send:typed-old', ledgerId]);
    expect(ids(subject.draw([old, reply], [typed, delivered()]))).toEqual(['old', ledgerId, 'reply', 'send:typed-old']);
  });

  test('the delivered spoken turn owns its draft and covering row despite an older held typed row', () => {
    const subject = scenario();
    const typed = held({ sendId: 'typed-old', message: 'waiting', acceptedAt: iso(-500) });
    const draft = { id: 'B', text: 'The logs are clean.' };
    subject.draw([old], [typed, spoken()]);
    const growing = subject.draw([old], [delivered(), typed], draft);
    expect(ids(growing)).toEqual(['old', ledgerId, 'draft:B', 'send:typed-old']);
    expect(subject.memory().drafts.get('B')?.sendId).toBe('stream-1:3');
    const covered = subject.draw([old, { ...reply, text: draft.text }], [delivered(), typed], draft);
    expect(ids(covered)).toEqual(['old', ledgerId, 'reply', 'send:typed-old']);
    expect(covered[2]?.speechId).toBe('draft:B');
  });

  test('a draft is always below the direct spoken turn', () => {
    const subject = scenario();
    subject.draw([old]);
    expect(ids(subject.draw([old], [spoken()], { id: 'B', text: 'Looking now.' }))).toEqual([
      'old',
      ledgerId,
      'draft:B',
    ]);
  });
});

describe('a held spoken turn while the ferret is busy', () => {
  const taskA = [old, row('toolA1', 'tool')];
  const draftA = { id: 'A', text: 'Still on task A.' };
  const replyA = row('replyA', 'assistant', draftA.text);

  test('busy journey: queue -> draft -> covering message -> echo, visible replacement and Voice speaks once', () => {
    const subject = scenario();
    const reader = createReader(
      (text, final) =>
        splitVoice(text, { final }).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : [])),
      isCutOnlyTurn,
    );
    const said: string[] = [];
    const observe = (entries: readonly TranscriptEntry[]) => {
      const visible = hideWaiting(entries);
      said.push(...reader.observe(visible, { live: true, visible: true }).lines.map(line => line.text));
      return visible;
    };
    observe(subject.draw([...taskA, replyA]));
    let actual = observe(subject.draw([...taskA, replyA], [held()]));
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId]);
    // This ledger row replaces the grey bubble, even though row slots deliberately omit its text.
    const replacement = actual.find(entry => entry.id === ledgerId);
    if (replacement === undefined) throw new Error('The spoken turn has no visible replacement.');
    expect(rowSlotEntry(replacement)).toBeNull();
    expect(actual.at(-1)?.ledger?.sendId).toBe('stream-1:3');
    const draft = { id: 'B', text: '<voice>The logs are clean.</voice>' };
    actual = observe(subject.draw([...taskA, replyA], [held()], draft));
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'draft:B']);
    const covering = row('replyB', 'assistant', draft.text);
    actual = observe(subject.draw([...taskA, replyA, covering], [held()], draft));
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'replyB']);
    expect(actual.at(-1)?.speechId).toBe('draft:B');
    const echo = row('echoB', 'user', '(voice) check the logs');
    actual = observe(subject.draw([...taskA, replyA, echo, covering], [delivered({ path: 'native-inline' })]));
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'replyB']);
    expect(actual.filter(entry => entry.send?.sendId === 'stream-1:3')).toHaveLength(1);
    expect(said).toEqual(['The logs are clean.']);
  });

  test('trails everything task A writes, for every held path and the durable queue', () => {
    const queue = { state: 'queued', stateAt: iso(0), revision: 1, waitReason: 'busy' } as const;
    for (const send of [held(), held({ path: 'native-file' }), held({ path: 'revive-queue' }), spoken({ queue })]) {
      const subject = scenario();
      subject.draw(taskA);
      expect(ids(subject.draw([...taskA, row('toolA2', 'tool'), replyA], [send]))).toEqual([
        'old',
        'toolA1',
        'toolA2',
        'replyA',
        ledgerId,
      ]);
    }
  });

  test('the earlier uncovered draft retains its turn when a send is queued behind it', () => {
    const subject = scenario();
    subject.draw(taskA, [], draftA);
    expect(ids(subject.draw(taskA, [held()], draftA))).toEqual(['old', 'toolA1', 'draft:A', ledgerId]);
    expect(ids(subject.draw(taskA, [held()], { id: 'A2', text: 'More on A.' }))).toEqual([
      'old',
      'toolA1',
      'draft:A2',
      ledgerId,
    ]);
  });

  test('a new draft takes up the oldest held turn before the fate poll catches up (R2 race 3)', () => {
    const subject = scenario();
    subject.draw(taskA, [], draftA);
    subject.draw([...taskA, replyA], [held()], draftA);
    const actual = subject.draw([...taskA, replyA], [held()], { id: 'B', text: 'Checking the logs now.' });
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'draft:B']);
    expect(actual.find(entry => entry.id === ledgerId)?.ledger?.fate).toBe('queued');
    expect(subject.memory().drafts.get('B')?.sendId).toBe('stream-1:3');
  });

  test('A can be covered in the same read that starts B; B is above its draft', () => {
    const subject = scenario();
    subject.draw(taskA, [], draftA);
    subject.draw(taskA, [held()], draftA);
    const actual = subject.draw([...taskA, replyA], [held()], { id: 'B', text: 'Checking now.' });
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'draft:B']);
    expect(actual.find(entry => entry.id === 'replyA')?.speechId).toBe('draft:A');
  });

  test('delivery evidence selects one event boundary, independent of its observed timestamp', () => {
    for (const observedAt of [iso(-90_000), iso(90_000)]) {
      const subject = scenario();
      subject.draw([...taskA, replyA], [held()]);
      expect(
        ids(
          subject.draw(
            [...taskA, replyA, reply],
            [delivered({ path: 'native-inline', evidence: { key: 'echoB', observedAt } })],
          ),
        ),
      ).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'reply']);
    }
  });

  test('a held row, the old reply, then the echo never reorder task A', () => {
    const subject = scenario();
    const before = subject.draw([...taskA, replyA], [held()]);
    const echo = row('echoB', 'user', '(voice) check the logs');
    const actual = subject.draw([...taskA, replyA, echo, reply], [delivered({ path: 'native-inline' })]);
    expect(ids(before)).toEqual(['old', 'toolA1', 'replyA', ledgerId]);
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA', ledgerId, 'reply']);
    expect(actual[3]?.send?.sendId).toBe('stream-1:3');
  });

  test('an ended interrupted draft allows the next held turn to be taken up', () => {
    const subject = scenario();
    subject.draw(taskA, [], draftA);
    subject.draw(taskA, [held()], { ...draftA, ended: true, endedAt: T0 + 9_000 });
    expect(ids(subject.draw(taskA, [held()], { id: 'B', text: 'New task.' }))).toEqual([
      'old',
      'toolA1',
      ledgerId,
      'draft:B',
    ]);
  });
});

describe('reload and echo handoff', () => {
  test('an empty loading frame is not a fabricated acceptance boundary before all loaded history', () => {
    const subject = scenario();
    subject.draw([]);
    expect(ids(subject.draw([old, reply], [spoken()]))).toEqual(['old', 'reply', ledgerId]);
  });

  test('an older echo wearing its newly observed send does not change a later send boundary', () => {
    const subject = scenario();
    const prior = row('prior-echo', 'user', 'prior message');
    subject.draw([old, prior]);
    const priorSend = spoken({ sendId: 'prior', message: prior.text, fate: 'delivered', acceptedAt: iso(-1_000) });
    expect(ids(subject.draw([old, prior, reply], [spoken(), priorSend]))).toEqual([
      'old',
      'send:prior',
      ledgerId,
      'reply',
    ]);
  });

  test('a remembered draft uses the same boundary when an older echo is re-keyed', () => {
    const subject = scenario();
    const prior = row('prior-echo', 'user', 'prior message');
    const draft = { id: 'B', text: 'Looking at the logs.' };
    subject.draw([old, prior]);
    subject.draw([old, prior], [spoken()], draft);
    const priorSend = spoken({ sendId: 'prior', message: prior.text, fate: 'delivered', acceptedAt: iso(-1_000) });
    expect(ids(subject.draw([old, prior], [spoken(), priorSend], draft))).toEqual([
      'old',
      'send:prior',
      ledgerId,
      'draft:B',
    ]);
  });

  test('the echo drops its content-free device anchor and owns the send from then on', () => {
    const subject = scenario();
    subject.draw([old]);
    subject.draw([old], [spoken()]);
    expect(subject.memory().anchors.has('stream-1:3')).toBe(true);
    const echo = row('echoB', 'user', '(voice) check the logs');
    subject.draw([old, echo, reply], [delivered()]);
    expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
    // A temporarily narrower transcript window does not invent a second take-up event.
    subject.draw([old, reply], [delivered()]);
    expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
  });

  test('an anchor keeps its boundary when older history is loaded above it', () => {
    const subject = scenario();
    subject.draw([old]);
    subject.draw([old], [spoken()]);
    expect(ids(subject.draw([row('older', 'assistant'), old, reply], [delivered()]))).toEqual([
      'older',
      'old',
      ledgerId,
      'reply',
    ]);
  });

  test('a direct anchor survives reload before its echo, with no send or reply clock comparisons', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };
    const subject = scenario();
    subject.draw([old]);
    subject.draw([old], [spoken()]);
    const live = subject.draw([old, reply], [delivered()]);
    writeSendAnchors('daemon:ferret', subject.memory().anchors, storage);
    const reloaded = drawConversation(
      [old, reply],
      [delivered()],
      null,
      emptyDrawMemory(readSendAnchors('daemon:ferret', storage)),
      T0 + 10_000,
    );
    expect(ids(reloaded.entries)).toEqual(ids(live));
    expect(ids(reloaded.entries)).toEqual(['old', ledgerId, 'reply']);
  });

  test('without a device anchor the echo is authoritative after reload, even for a formerly held turn', () => {
    const echo = row('echoB', 'user', '(voice) check the logs');
    const actual = drawConversation(
      [old, echo, reply],
      [delivered({ path: 'native-inline' })],
      null,
      emptyDrawMemory(),
      T0 + 10_000,
    );
    expect(ids(actual.entries)).toEqual(['old', ledgerId, 'reply']);
    expect(actual.entries[1]?.kind).toBe('user');
  });

  test('denied or corrupt storage does not prevent the live draw', () => {
    const denied = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('denied');
      },
    };
    expect(readSendAnchors('a', denied).size).toBe(0);
    expect(readSendAnchors('a', { ...denied, getItem: () => '{' }).size).toBe(0);
    expect(() => writeSendAnchors('a', new Map(), denied)).not.toThrow();
  });
});

/** Round 3: only a NEW turn proves a held send was taken up, and only a travelling send can be taken up. */
describe('a draft takes up a held spoken turn only when its turn is new', () => {
  const queue = { state: 'queued', stateAt: iso(0), revision: 1, waitReason: 'busy' } as const;
  const toolA1 = row('toolA1', 'tool');
  const toolA2 = row('toolA2', 'tool');
  const replyA1 = row('replyA1', 'assistant', 'Looking at task A first.');
  const replyA2 = row('replyA2', 'assistant', 'Task A part two is done.');
  const a1: HeldDraft = { id: 'turnA:0', turn: 'turnA', text: replyA1.text };
  const a2: HeldDraft = { id: 'turnA:1', turn: 'turnA', text: replyA2.text };
  const cancelled = (overrides: Partial<LedgerSendRecord> = {}) =>
    spoken({
      sendId: 'c',
      message: 'never mind',
      fate: 'cancelled',
      fateAt: iso(-30_000),
      acceptedAt: iso(-60_000),
      path: 'native-inline',
      ...overrides,
    });

  for (const [name, send] of [
    ['native-inline', held()],
    ['durable queue (busy)', spoken({ queue })],
  ] as const) {
    test(`the next block of the same busy turn leaves the ${name} send trailing, live and after reload`, () => {
      const subject = scenario();
      const tools = [old, toolA1];
      subject.draw(tools, [], a1);
      subject.draw([...tools, replyA1], [], { ...a1, ended: true, endedAt: T0 + 9_000 });
      expect(ids(subject.draw([...tools, replyA1, toolA2], [send]))).toEqual([
        'old',
        'toolA1',
        'replyA1',
        'toolA2',
        ledgerId,
      ]);
      const growing = subject.draw([...tools, replyA1, toolA2], [send], a2);
      expect(ids(growing)).toEqual(['old', 'toolA1', 'replyA1', 'toolA2', 'draft:turnA:1', ledgerId]);
      // The same turn's reply lands, then the owner's echo: no row ever moves.
      const landed = subject.draw([...tools, replyA1, toolA2, replyA2], [send], a2);
      expect(ids(landed)).toEqual(['old', 'toolA1', 'replyA1', 'toolA2', 'replyA2', ledgerId]);
      // Nothing was promoted into a device anchor, so a reload cannot place the send above task A's rows.
      expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
      const echo = row('echoB', 'user', '(voice) check the logs');
      const after = subject.draw([...tools, replyA1, toolA2, replyA2, echo], [delivered({ path: 'native-inline' })]);
      expect(ids(after)).toEqual(['old', 'toolA1', 'replyA1', 'toolA2', 'replyA2', ledgerId]);
    });
  }

  test('a text-tool-text busy turn: B trails task A, then the NEXT turn takes it up and B stays above its draft', () => {
    const subject = scenario();
    const tools = [old, toolA1];
    subject.draw(tools, [], a1);
    subject.draw([...tools, replyA1], [], { ...a1, ended: true, endedAt: T0 + 9_000 });
    subject.draw([...tools, replyA1, toolA2], [held()]);
    subject.draw([...tools, replyA1, toolA2], [held()], a2);
    const rows = [...tools, replyA1, toolA2, replyA2];
    subject.draw(rows, [held()], { ...a2, ended: true, endedAt: T0 + 9_500 });
    const b: HeldDraft = { id: 'turnB:0', turn: 'turnB', text: 'Checking the logs now.' };
    const actual = subject.draw(rows, [held()], b);
    expect(ids(actual)).toEqual(['old', 'toolA1', 'replyA1', 'toolA2', 'replyA2', ledgerId, 'draft:turnB:0']);
    const echo = row('echoB', 'user', '(voice) check the logs');
    const replyB = row('replyB', 'assistant', b.text);
    const done = subject.draw([...rows, echo, replyB], [delivered({ path: 'native-inline' })], b);
    expect(ids(done)).toEqual(['old', 'toolA1', 'replyA1', 'toolA2', 'replyA2', ledgerId, 'replyB']);
  });

  test('a harness with no turn on its draft keeps the earlier rule: a new draft takes up the held send', () => {
    const subject = scenario();
    subject.draw([old, toolA1], [], { id: 'A', text: 'Still on task A.' });
    const actual = subject.draw([old, toolA1, row('replyA', 'assistant', 'Still on task A.')], [held()], {
      id: 'B',
      text: 'Checking the logs now.',
    });
    expect(ids(actual).slice(-2)).toEqual([ledgerId, 'draft:B']);
  });

  test('a cancelled native-inline note keeps its place when a new draft starts (no flicker)', () => {
    const subject = scenario();
    const tools = [old, toolA1];
    const draftA: HeldDraft = { id: 'A', turn: 'A', text: 'Still on task A.' };
    const replyA = row('replyA', 'assistant', draftA.text);
    subject.draw(tools, [cancelled()]);
    subject.draw(tools, [cancelled()], draftA);
    const before = subject.draw([...tools, replyA], [cancelled(), held()], draftA);
    const actual = subject.draw([...tools, replyA], [cancelled(), held()], { id: 'B', turn: 'B', text: 'Checking.' });
    expect(ids(actual).indexOf('send:c')).toBe(ids(before).indexOf('send:c'));
    // The held spoken turn, not the settled note, is what the new draft takes up (R2 race 3).
    expect(ids(actual).slice(-2)).toEqual([ledgerId, 'draft:B']);
  });

  test('a cancelled note and a held send, first draft after both: the turn it was held in is unknown, so it trails', () => {
    const subject = scenario();
    const rows = [old, toolA1, row('replyA', 'assistant', 'Done with A.')];
    subject.draw(rows, [cancelled(), held()]);
    const actual = subject.draw(rows, [cancelled(), held()], { id: 'B', turn: 'B', text: 'Checking the logs now.' });
    const next = subject.draw(rows, [cancelled(), held()], {
      id: 'B',
      turn: 'B',
      text: 'Checking the logs now, more.',
    });
    // No draft of the current turn was seen when the send was first held (a reload looks the same): nothing takes it up.
    expect(ids(actual).slice(-2)).toEqual(['draft:B', ledgerId]);
    expect(ids(next)).toEqual(ids(actual));
    expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
  });

  test('a cancelled queued message is not taken up by a draft and never jumps', () => {
    const subject = scenario();
    const tools = [old, toolA1];
    const cancelledQueued = cancelled({
      sendId: 'q',
      path: 'direct',
      queue: { state: 'cancelled', stateAt: iso(-30_000), revision: 2 },
    });
    subject.draw(tools, [cancelledQueued]);
    subject.draw(tools, [cancelledQueued], a1);
    const before = subject.draw([...tools, replyA1], [cancelledQueued, spoken({ queue })], a1);
    const actual = subject.draw([...tools, replyA1], [cancelledQueued, spoken({ queue })], {
      id: 'turnB:0',
      turn: 'turnB',
      text: 'Checking the logs now.',
    });
    expect(ids(actual).indexOf('send:q')).toBe(ids(before).indexOf('send:q'));
    expect(ids(actual).slice(-2)).toEqual([ledgerId, 'draft:turnB:0']);
  });

  test('a covered draft keeps no text in memory', () => {
    const subject = scenario();
    subject.draw([old], [], a1);
    subject.draw([old, replyA1], [], a1);
    expect(subject.memory().drafts.get('turnA:0')?.text).toBeUndefined();
  });
});

/** Round 4: "the same turn" is the turn the send was HELD in, never the last draft the chat happened to remember. */
describe('a held spoken turn remembers the turn it was held in', () => {
  const queue = { state: 'queued', stateAt: iso(0), revision: 1, waitReason: 'busy' } as const;
  const userA = row('userA', 'user', 'do task A');
  const toolA1 = row('toolA1', 'tool');
  const routes = [
    ['native-inline', held()],
    ['durable queue (busy)', spoken({ queue })],
  ] as const;

  for (const [name, send] of routes) {
    test(`a busy turn that opens with a tool: its first block leaves the ${name} send trailing (P3)`, () => {
      const subject = scenario();
      const z: HeldDraft = { id: 'Z:0', turn: 'Z', text: 'Earlier answer for Z.' };
      const replyZ = row('replyZ', 'assistant', z.text);
      subject.draw([old], [], z);
      subject.draw([old, replyZ], [], { ...z, ended: true, endedAt: T0 + 1_000 });
      const rows = [old, replyZ, userA, toolA1];
      expect(ids(subject.draw(rows, [send]))).toEqual(['old', 'replyZ', 'userA', 'toolA1', ledgerId]);
      const a0: HeldDraft = { id: 'A:0', turn: 'A', text: 'Task A is done.' };
      expect(ids(subject.draw(rows, [send], a0))).toEqual(['old', 'replyZ', 'userA', 'toolA1', 'draft:A:0', ledgerId]);
      // Nothing was promoted into a device anchor: a reload cannot put the send above task A's rows.
      expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
      const replyA = row('replyA', 'assistant', a0.text);
      expect(ids(subject.draw([...rows, replyA], [send], a0))).toEqual([
        'old',
        'replyZ',
        'userA',
        'toolA1',
        'replyA',
        ledgerId,
      ]);
      const echo = row('echoB', 'user', '(voice) check the logs');
      const after = subject.draw([...rows, replyA, echo], [delivered({ path: 'native-inline' })], a0);
      expect(ids(after)).toEqual(['old', 'replyZ', 'userA', 'toolA1', 'replyA', ledgerId]);
    });

    test(`a reload in the middle of a busy turn: the next block leaves the ${name} send trailing (P4)`, () => {
      const subject = scenario();
      const rows = [old, userA, toolA1, row('replyA0', 'assistant', 'Looking.'), row('toolA2', 'tool')];
      expect(ids(subject.draw(rows, [send])).at(-1)).toBe(ledgerId);
      const a1: HeldDraft = { id: 'A:1', turn: 'A', text: 'Part two done.' };
      expect(ids(subject.draw(rows, [send], a1)).slice(-2)).toEqual(['draft:A:1', ledgerId]);
      expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
      const replyA1 = row('replyA1', 'assistant', a1.text);
      expect(ids(subject.draw([...rows, replyA1], [send], a1)).slice(-2)).toEqual(['replyA1', ledgerId]);
    });

    test(`a draft of the next turn still takes up the ${name} send it was seen to follow (P5)`, () => {
      const subject = scenario();
      const a0: HeldDraft = { id: 'A:0', turn: 'A', text: 'Looking at A.' };
      const replyA = row('replyA', 'assistant', a0.text);
      subject.draw([old, toolA1], [], a0);
      subject.draw([old, toolA1, replyA], [send], { ...a0, ended: true, endedAt: T0 + 1_000 });
      const b0: HeldDraft = { id: 'B:0', turn: 'B', text: 'Checking the logs.' };
      expect(ids(subject.draw([old, toolA1, replyA], [send], b0)).slice(-2)).toEqual([ledgerId, 'draft:B:0']);
    });
  }

  test('a turn the chat saw no draft of and a user row it saw arrive: held-in stays unknown', () => {
    const subject = scenario();
    const a0: HeldDraft = { id: 'A:0', turn: 'A', text: 'Looking at A.' };
    const replyA = row('replyA', 'assistant', a0.text);
    subject.draw([old], [], a0);
    subject.draw([old, replyA], [], { ...a0, ended: true, endedAt: T0 + 1_000 });
    const rows = [old, replyA, userA, toolA1];
    subject.draw(rows, [held()]);
    const got = subject.draw(rows, [held()], { id: 'A2:0', turn: 'A2', text: 'Task A, second try.' });
    expect(ids(got).slice(-2)).toEqual(['draft:A2:0', ledgerId]);
  });

  test('a send the chat never saw pending has no held-in turn: no draft takes it up', () => {
    const subject = scenario();
    const rows = subject.draw([old, userA, toolA1], [held()]);
    const drawn = withDraft(rows, { id: 'B:0', turn: 'B', text: 'Checking the logs.' }, new Map(), T0, new Map());
    expect(ids(drawn.entries).slice(-2)).toEqual(['draft:B:0', ledgerId]);
  });
});

describe('a held spoken send after a direct send not yet echoed (P6)', () => {
  const queue = { state: 'queued', stateAt: iso(0), revision: 1, waitReason: 'busy' } as const;
  const routes = [
    ['native-inline', spoken({ fate: 'queued', path: 'native-inline' })],
    ['durable queue', spoken({ queue })],
  ] as const;
  const openers = [
    ['typed', spoken({ sendId: 'C', message: 'do task C', acceptedAt: iso(-500) })],
    ['spoken', spoken({ sendId: 'C', message: '(voice) do task C', acceptedAt: iso(-500) })],
  ] as const;
  for (const [openerName, opener] of openers)
    for (const [routeName, send] of routes)
      test(`a ${openerName} send C, then a ${routeName} send B: C's draft does not take B up`, () => {
        const subject = scenario();
        const z: HeldDraft = { id: 'Z:0', turn: 'Z', text: 'Earlier answer.' };
        const replyZ = row('replyZ', 'assistant', z.text);
        subject.draw([old], [], z);
        subject.draw([old, replyZ], [], { ...z, ended: true, endedAt: T0 + 1_000 });
        subject.draw([old, replyZ], [opener, send]);
        const got = ids(subject.draw([old, replyZ], [opener, send], { id: 'C:0', turn: 'C', text: 'Working on C.' }));
        expect(got.indexOf(ledgerId)).toBeGreaterThan(got.indexOf('draft:C:0'));
        expect(subject.memory().anchors.has('stream-1:3')).toBe(false);
      });
});

describe('a held spoken send after a delivered own send whose echo is drawn as a send row (P7)', () => {
  const queue = { state: 'queued', stateAt: iso(0), revision: 1, waitReason: 'busy' } as const;
  const routes = [
    ['native-inline', spoken({ fate: 'queued', path: 'native-inline' })],
    ['durable queue', spoken({ queue })],
  ] as const;
  for (const [routeName, send] of routes)
    test(`C is typed, delivered and drafting, then a ${routeName} send B: the NEXT turn's draft takes B up, B above it`, () => {
      const subject = scenario();
      const c = spoken({
        sendId: 'C',
        message: 'do task C',
        acceptedAt: iso(-500),
        fate: 'delivered',
        evidence: { key: 'userC', observedAt: iso(-400) },
      });
      const userC = row('userC', 'user', 'do task C', T0 - 400);
      subject.draw([old], [c]);
      subject.draw([old, userC], [c]);
      const dc: HeldDraft = { id: 'C:0', turn: 'C', text: 'Working on C.' };
      subject.draw([old, userC], [c], dc);
      subject.draw([old, userC], [c, send], dc);
      const replyC = row('replyC', 'assistant', dc.text);
      subject.draw([old, userC, replyC], [c, send], { ...dc, ended: true, endedAt: T0 + 2_000 });
      const got = ids(subject.draw([old, userC, replyC], [c, send], { id: 'D:0', turn: 'D', text: 'Working on B.' }));
      expect(got.indexOf(ledgerId)).toBeLessThan(got.indexOf('draft:D:0'));
    });
});

describe('a spoken message that waits in Ferretry’s own queue for a busy ferret', () => {
  // Walk records: the queue holds the message from the first moment; the ledger row is accepted, then turns to a tombstone
  // ("nothing was typed") a few milliseconds before the queue says queued, waiting, busy.
  const queued = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}): QueuedMessage =>
    ({
      v: 1,
      id: 'stream-1:3',
      sender: 'human',
      by: { kind: 'owner' },
      text: '(voice) check the logs',
      attachmentIds: [],
      enqueuedAt: iso(0),
      state: 'queued',
      stateAt: iso(0),
      revision: 1,
      ...overrides,
    }) as QueuedMessage;
  const tombstone = (overrides: Partial<LedgerSendRecord> = {}) => spoken({ withdrawn: true, ...overrides });
  const busy = { state: 'queued', waitReason: 'busy' } as const;
  /** What the page draws: the ledger joined to the queue, placed, with the waiting ones folded away. */
  const shown = (sends: readonly LedgerSendRecord[], queue: readonly QueuedMessage[]) =>
    hideWaiting(
      drawConversation([old, row('work', 'tool')], joinQueue(sends, queue), null, emptyDrawMemory(), T0 + 5_000)
        .entries,
    );

  test('is one spoken line at every moment, never gone: first look, typing, refused as busy, delivered', () => {
    const line = (entries: readonly TranscriptEntry[]) => entries.filter(entry => entry.id === ledgerId);
    // 0.0 s: only the queue has it.
    expect(line(shown([], [queued()]))).toHaveLength(1);
    // +1.5 s: typing, the ledger accepted it directly.
    expect(line(shown([spoken()], [queued({ state: 'typing' })]))).toHaveLength(1);
    // +1.54 s: the ledger took it back ("nothing was typed"), the queue says queued, waiting, busy.
    const waiting = shown([tombstone()], [queued(busy)]);
    expect(line(waiting)).toHaveLength(1);
    expect(waiting.at(-1)?.ledger?.queue?.waitReason).toBe('busy');
    // The same again a minute later: accepted, then a tombstone again.
    expect(line(shown([tombstone({ acceptedAt: iso(60_000) })], [queued(busy)]))).toHaveLength(1);
    // The ferret is free: delivered, and the line is the same one.
    const delivered = shown(
      [{ ...spoken(), fate: 'delivered', fateAt: iso(9_000), evidence: { key: 'echo', observedAt: iso(9_000) } }],
      [queued({ state: 'delivered' })],
    );
    expect(line(delivered)).toHaveLength(1);
  });

  test('is the same one line with the id the voice repair gives (a dash), by the speech markers and not by the colon', () => {
    const dashed = { sendId: 'stream-1-3' } as const;
    const lineId = 'send:stream-1-3';
    const line = (entries: readonly TranscriptEntry[]) => entries.filter(entry => entry.id === lineId);
    const queueOf = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}) =>
      queued({ id: 'stream-1-3', ...overrides });
    expect(line(shown([], [queueOf()]))).toHaveLength(1);
    expect(line(shown([spoken(dashed)], [queueOf({ state: 'typing' })]))).toHaveLength(1);
    expect(line(shown([tombstone(dashed)], [queueOf(busy)]))).toHaveLength(1);
    expect(line(shown([tombstone({ ...dashed, acceptedAt: iso(60_000) })], [queueOf(busy)]))).toHaveLength(1);
    const done = {
      ...spoken(dashed),
      fate: 'delivered',
      fateAt: iso(9_000),
      evidence: { key: 'echo', observedAt: iso(9_000) },
    } as const;
    expect(line(shown([done], [queueOf({ state: 'delivered' })]))).toHaveLength(1);
  });

  test('stands once when the queue says delivered one read before the send list does, and the ferret’s own line is already there', () => {
    // The tombstone is still what the ledger holds; the queue and the transcript (the owner’s echo) already know it arrived.
    const echo = row('echo', 'user', '(voice) check the logs', T0 + 3_000);
    const work = row('work', 'tool');
    const drawn = hideWaiting(
      drawConversation(
        [old, work, echo, row('answer', 'assistant', 'on it', T0 + 4_000)],
        joinQueue([tombstone()], [queued({ state: 'delivered', stateAt: iso(3_000) })]),
        null,
        emptyDrawMemory(),
        T0 + 5_000,
      ).entries,
    );
    expect(drawn.filter(entry => entry.send?.sendId === 'stream-1:3' || entry.id === ledgerId)).toHaveLength(1);
    expect(ids(drawn)).toEqual(['old', 'work', ledgerId, 'answer']);
  });

  test('drawn in place at its first moment, then refused as busy: it trails what the ferret writes meanwhile, and stays there on delivery', () => {
    const subject = scenario();
    const draw = (
      entries: readonly TranscriptEntry[],
      sends: readonly LedgerSendRecord[],
      queue: readonly QueuedMessage[],
    ) => subject.draw(entries, joinQueue(sends, queue));
    subject.draw([old]);
    // +1.5 s: typing, the ledger accepted it directly: it is drawn where it was said.
    expect(ids(draw([old], [spoken()], [queued({ state: 'typing' })]))).toEqual(['old', ledgerId]);
    // The typing was refused (tombstone), the queue says queued, waiting, busy, and the ferret goes on writing.
    const work = [row('w1', 'tool'), row('w2', 'assistant', 'still on it')];
    expect(ids(draw([old, ...work], [tombstone()], [queued(busy)]))).toEqual(['old', 'w1', 'w2', ledgerId]);
    // Refused again a minute later, and one more row written: still the end, still one line.
    const more = [...work, row('w3', 'tool')];
    expect(ids(draw([old, ...more], [tombstone({ acceptedAt: iso(60_000) })], [queued(busy)]))).toEqual([
      'old',
      'w1',
      'w2',
      'w3',
      ledgerId,
    ]);
    // Delivered: the owner's echo is in the transcript after what the ferret wrote, and the line is that one row.
    const echo = row('echoB', 'user', '(voice) check the logs');
    expect(ids(draw([old, ...more, echo], [delivered()], [queued({ state: 'delivered' })]))).toEqual([
      'old',
      'w1',
      'w2',
      'w3',
      ledgerId,
    ]);
    // The ferret answers it: the reply is below the line, and nothing moves.
    expect(
      ids(draw([old, ...more, echo, row('answer', 'assistant')], [delivered()], [queued({ state: 'delivered' })])),
    ).toEqual(['old', 'w1', 'w2', 'w3', ledgerId, 'answer']);
  });

  test('two lines waiting stand at the end in their order, also after the page is loaded anew', () => {
    const subject = scenario();
    const second = { sendId: 'stream-1:4', acceptedAt: iso(800), message: '(voice) and the metrics' } as const;
    const secondQueued = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}) =>
      queued({ id: 'stream-1:4', text: second.message, enqueuedAt: iso(800), stateAt: iso(800), ...overrides });
    const draw = (
      entries: readonly TranscriptEntry[],
      sends: readonly LedgerSendRecord[],
      queue: readonly QueuedMessage[],
    ) => subject.draw(entries, joinQueue(sends, queue));
    subject.draw([old]);
    // Both were drawn in place for a moment, then both were refused.
    draw([old], [spoken(), spoken(second)], [queued({ state: 'typing' }), secondQueued({ state: 'typing' })]);
    const work = [row('w1', 'tool'), row('w2', 'assistant', 'busy')];
    const waiting = draw([old, ...work], [tombstone(), tombstone(second)], [queued(busy), secondQueued(busy)]);
    expect(ids(waiting)).toEqual(['old', 'w1', 'w2', ledgerId, 'send:stream-1:4']);
    // After a reload (no draw memory) the same.
    expect(
      ids(
        hideWaiting(
          drawConversation(
            [old, ...work],
            joinQueue([tombstone(), tombstone(second)], [queued(busy), secondQueued(busy)]),
            null,
            emptyDrawMemory(),
            T0 + 5_000,
          ).entries,
        ),
      ),
    ).toEqual(['old', 'w1', 'w2', ledgerId, 'send:stream-1:4']);
  });

  test('two lines waiting keep the order they were spoken in while the first is tried again (typing, then refused again)', () => {
    const subject = scenario();
    const long = { sendId: 'stream-1:3' } as const;
    const short = { sendId: 'stream-1:4', acceptedAt: iso(800), message: '(voice) and the metrics' } as const;
    const shortQueued = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}) =>
      queued({ id: 'stream-1:4', text: short.message, enqueuedAt: iso(800), stateAt: iso(800), ...overrides });
    const draw = (
      entries: readonly TranscriptEntry[],
      sends: readonly LedgerSendRecord[],
      queue: readonly QueuedMessage[],
    ) => subject.draw(entries, joinQueue(sends, queue));
    const work = [row('w1', 'tool'), row('w2', 'assistant', 'busy')];
    const order = ['old', 'w1', 'w2', ledgerId, 'send:stream-1:4'];
    subject.draw([old]);
    // Both refused and waiting, the first one was said first.
    expect(ids(draw([old, ...work], [tombstone(long), tombstone(short)], [queued(busy), shortQueued(busy)]))).toEqual(
      order,
    );
    // A minute later the first one is tried again: accepted again (a later time), typing for a moment, the second still waits.
    const again = { acceptedAt: iso(60_000) } as const;
    expect(
      ids(
        draw(
          [old, ...work],
          [spoken({ ...long, ...again }), tombstone(short)],
          [queued({ state: 'typing' }), shortQueued(busy)],
        ),
      ),
    ).toEqual(order);
    // Refused again.
    expect(
      ids(
        draw([old, ...work], [tombstone({ ...long, ...again }), tombstone(short)], [queued(busy), shortQueued(busy)]),
      ),
    ).toEqual(order);
    // The first one is delivered: its echo (written after its last try) is in the transcript, the second one still waits below it.
    const echo = row('echoB', 'user', '(voice) check the logs', T0 + 61_000);
    expect(
      ids(
        draw(
          [old, ...work, echo],
          [{ ...delivered(), acceptedAt: iso(60_000) }, tombstone(short)],
          [queued({ state: 'delivered' }), shortQueued(busy)],
        ),
      ),
    ).toEqual(order);
    // The moment of delivery, before its echo is in the transcript: the first one is delivered, the second one still waits.
    expect(
      ids(
        draw(
          [old, ...work],
          [{ ...delivered(), acceptedAt: iso(60_000) }, tombstone(short)],
          [queued({ state: 'delivered' }), shortQueued(busy)],
        ),
      ),
    ).toEqual(order);
    // The page loaded anew while the first one is tried again (typing): the same order, from no memory at all.
    expect(
      ids(
        hideWaiting(
          drawConversation(
            [old, ...work],
            joinQueue(
              [spoken({ ...long, ...again }), tombstone(short)],
              [queued({ state: 'typing' }), shortQueued(busy)],
            ),
            null,
            emptyDrawMemory(),
            T0 + 5_000,
          ).entries,
        ),
      ),
    ).toEqual(order);
  });

  test('an ordinary spoken turn the ferret takes at once keeps its place before its reply', () => {
    const subject = scenario();
    subject.draw([old]);
    expect(ids(subject.draw([old, reply], joinQueue([spoken()], [queued({ state: 'typing' })])))).toEqual([
      'old',
      ledgerId,
      'reply',
    ]);
    expect(ids(subject.draw([old, reply], joinQueue([delivered()], [queued({ state: 'delivered' })])))).toEqual([
      'old',
      ledgerId,
      'reply',
    ]);
  });

  test('two spoken ones waiting keep their order', () => {
    const second = { sendId: 'stream-1:4', acceptedAt: iso(800), message: '(voice) and the metrics' } as const;
    const entries = shown(
      [tombstone(), tombstone(second)],
      [
        queued(busy),
        queued({ ...busy, id: 'stream-1:4', text: second.message, enqueuedAt: iso(800), stateAt: iso(800) }),
      ],
    );
    expect(ids(entries).filter(id => id.startsWith('send:'))).toEqual([ledgerId, 'send:stream-1:4']);
  });

  test('a typed message that waits stays in the queue only, as it always did', () => {
    const typed = { sendId: 'typed-1', message: 'ship it' } as const;
    const entries = shown([tombstone(typed)], [queued({ ...busy, id: 'typed-1', text: 'ship it' })]);
    expect(ids(entries)).not.toContain('send:typed-1');
  });

  test('a message of Ferretry or of another ferret is never drawn as the person’s words', () => {
    const notice = shown(
      [tombstone({ sendId: 'n1', message: '(voice) check the logs', senderKind: 'daemon' })],
      [queued({ ...busy, id: 'n1', sender: 'daemon', by: { kind: 'ferretry', feature: 'Warden' } })],
    );
    const peer = shown(
      [
        tombstone({
          sendId: 'p1',
          message: '(voice) check the logs',
          from: 'abc',
          fromName: 'rhett',
          senderKind: 'agent',
        }),
      ],
      [queued({ ...busy, id: 'p1', sender: 'agent', from: 'abc', fromName: 'rhett' })],
    );
    expect(ids(notice)).not.toContain('send:n1');
    expect(ids(peer)).not.toContain('send:p1');
  });
});
