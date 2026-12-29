import { describe, expect, it } from 'bun:test';
import {
  type Answer,
  cards,
  initial,
  type Item,
  nextAction,
  noteOf,
  ownNote,
  type Progress,
  running,
  type Stage,
  step,
  type Watch,
} from '../../../app/features/import-kit/install-watch.ts';

const SLOW = 180_000;
const item = (harness: string, stage: Stage, sentence?: string): Item => ({
  harness,
  how: `Install ${harness}.`,
  stage,
  ...(sentence === undefined ? {} : { sentence }),
});
const progress = (...items: Item[]): Progress => ({
  running: items.some(one => one.stage === 'waiting' || one.stage === 'installing' || one.stage === 'checking'),
  items,
});
const IDLE = progress();

/** Sends a read now (its number is what `sent` is afterwards) and returns the state and that number. */
const send = (state: Watch): { state: Watch; id: number } => {
  const next = step(state, { type: 'sent' }).state;
  return { state: next, id: next.sent };
};
const read = (state: Watch, now: number, answer: Progress) => {
  const sent = send(state);
  return step(sent.state, { type: 'read', id: sent.id, now, progress: answer });
};
const answered = (state: Watch, answer: Answer, now = 0): Watch => step(state, { type: 'answered', answer, now }).state;
const started = (state: Watch, keys: string[], now = 0): Watch => step(state, { type: 'started', keys, now }).state;

describe('what the agents page believes about an install (the pure model)', () => {
  it('every read takes in the tools that run now: found, ticked ONCE, and Next waits (blocker 2: a reload in the first half)', () => {
    let out = read(initial(0), 1, progress(item('fourth', 'installing')));
    expect([...out.state.found]).toEqual(['fourth']);
    expect(out.tick).toEqual(['fourth']);
    expect(nextAction(out.state, SLOW)).toBe('wait');
    // The second half starts: Codex joins the progress and is taken in at THIS read, not only on arrival.
    out = read(out.state, 2, progress(item('fourth', 'installing'), item('codex', 'waiting')));
    expect([...out.state.found].sort()).toEqual(['codex', 'fourth']);
    expect(out.tick).toEqual(['codex']);
    // A person who unticked it is not overruled by the next read while it keeps running.
    out = read(out.state, 3, progress(item('fourth', 'installing'), item('codex', 'waiting')));
    expect(out.tick).toEqual([]);
    // It stops running; a LATER run ticks it again, once.
    out = read(out.state, 4, progress(item('fourth', 'done'), item('codex', 'done')));
    expect(out.letGo).toBe(true);
    expect(nextAction(out.state, SLOW)).toBe('install');
    out = read(out.state, 5, progress(item('codex', 'installing')));
    expect(out.tick).toEqual(['codex']);
  });

  it('an own install is never taken for a found one, and when its request answers own is empty at once (blocker 5)', () => {
    let state = started(initial(0), ['codex']);
    state = read(state, 1, progress(item('codex', 'installing'))).state;
    expect([...state.own]).toEqual(['codex']);
    expect([...state.found]).toEqual([]);
    expect(nextAction(state, SLOW)).toBe('wait');
    state = answered(state, { kind: 'failed', words: { codex: 'Codex could not be installed: disk is full.' } });
    expect([...state.own]).toEqual([]);
    // The page asks again; the answer is that nothing runs, and Next is the page's own.
    const out = read(state, 5, progress(item('codex', 'failed', 'disk is full')));
    expect([...running(out.state)]).toEqual([]);
    expect(nextAction(out.state, SLOW)).toBe('install');
  });

  it('a read sent BEFORE an own request started or answered is dropped, however late it arrives', () => {
    const before = send(initial(0));
    let state = started(before.state, ['codex']);
    const late = step(state, { type: 'read', id: before.id, now: 9, progress: progress(item('codex', 'installing')) });
    expect(late.state).toBe(state);
    const mid = send(state);
    state = answered(mid.state, { kind: 'done' });
    const later = step(state, { type: 'read', id: mid.id, now: 10, progress: progress(item('codex', 'installing')) });
    expect(later.state).toBe(state);
    expect([...state.found]).toEqual([]);
  });

  it('Next waits while a found install runs; after 3 minutes on one step, or blind for 3 minutes, it goes on and installs nothing (blocker 1)', () => {
    let state = read(initial(0), 1000, progress(item('fourth', 'installing'))).state;
    expect(nextAction(step(state, { type: 'time', now: 1000 + SLOW - 1 }).state, SLOW)).toBe('wait');
    const later = step(state, { type: 'time', now: 1000 + SLOW }).state;
    expect(nextAction(later, SLOW)).toBe('go-on');
    expect(noteOf(later, 'fourth', 'Fourth', SLOW)).toBe(
      'Still installing. You can go on; Fourth is added when it is ready.',
    );
    // A new step starts the 3 minutes again.
    state = read(later, 1000 + SLOW + 1, progress(item('fourth', 'checking'))).state;
    expect(nextAction(state, SLOW)).toBe('wait');
    // Blind: the reads stop answering.
    state = step(state, { type: 'lost', id: 1, now: 1000 + SLOW + 1 + SLOW }).state;
    expect(nextAction(state, SLOW)).toBe('go-on');
    // Going on names what was ticked and neither here nor running (blocker 1: Codex is not forgotten).
    const gone = step(state, { type: 'went-on', ticked: ['fourth', 'codex', 'git'], here: new Set(['git']) }).state;
    expect([...gone.deferred]).toEqual(['codex']);
  });

  it('the note "Still installing. You can go on" is only on a card that still runs (blocker 2b)', () => {
    let state = read(initial(0), 0, progress(item('fourth', 'installing'), item('codex', 'waiting'))).state;
    state = read(state, 10, progress(item('fourth', 'done'), item('codex', 'installing'))).state;
    state = step(state, { type: 'time', now: 10 + SLOW }).state;
    expect(noteOf(state, 'fourth', 'Fourth', SLOW)).toBeUndefined();
    expect(noteOf(state, 'codex', 'Codex', SLOW)).toBeDefined();
  });

  it('an own install after 3 minutes has one line: reload, it goes on', () => {
    const state = started(initial(0), ['codex'], 0);
    expect(ownNote(step(state, { type: 'time', now: SLOW - 1 }).state, SLOW)).toBeUndefined();
    expect(ownNote(step(state, { type: 'time', now: SLOW }).state, SLOW)).toBe(
      'Still installing. You can reload this page; the install goes on.',
    );
  });

  it('failure words: the newest replace the old ones (4a); a 409 changes no words and the next read finds the install (4b); a card stands without a progress read (4c)', () => {
    let state = started(initial(0), ['codex']);
    state = answered(state, { kind: 'failed', words: { codex: 'disk is full' } });
    expect(cards(state)).toEqual([{ harness: 'codex', how: '', stage: 'failed', sentence: 'disk is full' }]);
    state = started(state, ['codex']);
    expect(cards(state)).toEqual([]);
    state = answered(state, { kind: 'failed', words: { codex: 'the download stopped' } });
    expect(cards(state)[0]?.sentence).toBe('the download stopped');
    state = started(state, ['codex']);
    state = answered(state, { kind: 'busy' });
    expect([...state.own]).toEqual([]);
    const found = read(state, 3, progress(item('claude-code', 'installing'), item('codex', 'waiting')));
    expect([...found.state.found].sort()).toEqual(['claude-code', 'codex']);
  });

  it('going back and forward again: the state is a new one and what the next read says, never an old picture', () => {
    const old = read(initial(0), 1, progress(item('codex', 'installing'))).state;
    expect(old.found.size).toBe(1);
    const fresh = initial(100);
    expect(running(fresh).size).toBe(0);
    const out = read(fresh, 101, IDLE);
    expect(out.tick).toEqual([]);
    expect(nextAction(out.state, SLOW)).toBe('install');
  });
  it('reads can overtake each other: after read 2 is taken in, read 1 arriving later changes nothing', () => {
    const first = send(initial(0));
    const second = send(first.state);
    const state = step(second.state, {
      type: 'read',
      id: second.id,
      now: 5,
      progress: progress(item('codex', 'installing')),
    }).state;
    expect([...state.found]).toEqual(['codex']);
    const late = step(state, { type: 'read', id: first.id, now: 6, progress: IDLE });
    expect(late.state).toBe(state);
    expect([...state.found]).toEqual(['codex']);
  });
  it('between the two halves of one request the daemon runs and lists nothing running: what was found stays, and Next waits', () => {
    let out = read(initial(0), 1, progress(item('fourth', 'installing')));
    out = read(out.state, 2, { running: true, items: [item('fourth', 'done')] });
    expect([...out.state.found]).toEqual(['fourth']);
    expect(out.letGo).toBe(false);
    expect(nextAction(out.state, SLOW)).toBe('wait');
    // The daemon has really finished: Next is the page's own again.
    out = read(out.state, 3, { running: false, items: [item('fourth', 'done')] });
    expect(nextAction(out.state, SLOW)).toBe('install');
    expect(out.letGo).toBe(true);
  });

  it("a read that shows a tool running again drops that tool's old failure words", () => {
    let state = started(initial(0), ['codex']);
    state = answered(state, { kind: 'failed', words: { codex: 'Codex: disk full' } });
    expect(state.failed.codex).toBe('Codex: disk full');
    const out = read(state, 5, progress(item('codex', 'installing')));
    expect(out.state.failed.codex).toBeUndefined();
  });
});
