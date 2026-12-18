import { describe, expect, test } from 'bun:test';
import { createReader } from '../../../../../voice/contract/index.ts';
import { isCutOnlyTurn, splitVoice } from '../../../../contract/index.ts';
import { drawConversation, emptyDrawMemory } from '../../../../app/chat/conversation-draw.ts';
import type { HeldDraft } from '../../../../app/chat/reply-draft.ts';
import { readSendAnchors, writeSendAnchors } from '../../../../app/chat/send-anchors.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { hideWaiting } from '../../../../app/chat/waiting-fold.ts';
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
