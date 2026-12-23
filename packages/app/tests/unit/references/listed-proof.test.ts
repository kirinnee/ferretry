import { describe, expect, test } from 'bun:test';
import { createListedProof, type ListedJudgement } from '../../../src/references/listed-proof.ts';

/** A list of names per ferret that a test moves by hand, with every read counted and any read made to fail or wait. */
const world = () => {
  const lists = new Map<string, Set<string>>([['f1', new Set(['dev'])]]);
  const reads: string[] = [];
  const failing = new Set<string>();
  let gate: Promise<void> | undefined;
  let nextGate: Promise<void> | undefined;
  const changes = new Set<(ferret: string) => void>();
  const lives = new Set<() => void>();
  const proof = createListedProof<Set<string>>({
    read: async ferret => {
      reads.push(ferret);
      const held = nextGate ?? gate;
      nextGate = undefined;
      const copy = new Set(lists.get(ferret) ?? []);
      if (held !== undefined) await held;
      if (failing.has(ferret)) throw new Error('refused');
      return copy;
    },
    judge: (list, _ferret, key): ListedJudgement => (list.has(key) ? 'open' : 'absent'),
    changes: onChange => {
      changes.add(onChange);
      return () => changes.delete(onChange);
    },
    live: onLive => {
      lives.add(onLive);
      return () => lives.delete(onLive);
    },
  });
  return {
    proof,
    reads,
    lists,
    failing,
    changed: (ferret: string) => {
      for (const listener of [...changes]) listener(ferret);
    },
    recovered: () => {
      for (const listener of [...lives]) listener();
    },
    hold: () => {
      let open!: () => void;
      gate = new Promise<void>(resolve => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
    /** Only the NEXT read waits for the returned function. */
    slowNext: () => {
      let open!: () => void;
      nextGate = new Promise<void>(resolve => {
        open = resolve;
      });
      return open;
    },
    listening: () => changes.size + lives.size,
  };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};
const scope = { ferret: 'f1' };

describe('a list proof that never calls a key closed from a list that could not have known it', () => {
  test('a key the held list lacks reads once, is text until that read is back, then closed', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    await settle();
    expect(w.reads).toEqual(['f1']);
    w.proof.want(['app'], scope);
    expect(w.proof.state('app', scope)).toBeUndefined();
    const open = w.hold();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(w.reads).toEqual(['f1', 'f1']);
    expect(w.proof.state('app', scope)).toBeUndefined();
    open();
    await settle();
    expect(w.proof.state('app', scope)).toBe('closed');
    expect(w.proof.state('dev', scope)).toBe('open');
    release();
  });

  test('a shell added with no event is open once a text names it, and never closed on the way', async () => {
    const w = world();
    const seen: (string | undefined)[] = [];
    w.proof.subscribe(() => seen.push(w.proof.state('app', scope)));
    const release = w.proof.watch(scope);
    w.proof.want(['dev'], scope);
    await settle();
    w.lists.get('f1')?.add('app');
    w.proof.want(['app'], scope);
    await settle();
    expect(w.proof.state('app', scope)).toBe('open');
    expect(seen).not.toContain('closed');
    release();
  });

  test('keys wanted in one tick share ONE read, and a key a read did not find is not asked for again until a change', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    for (let each = 0; each < 200; each += 1) w.proof.want([`gone-${each % 7}`], scope);
    await settle();
    expect(w.reads).toEqual(['f1']);
    expect(w.proof.state('gone-3', scope)).toBe('closed');
    for (let each = 0; each < 200; each += 1) w.proof.want([`gone-${each % 7}`], scope);
    await settle();
    expect(w.reads).toEqual(['f1']);
    w.changed('f1');
    await settle();
    expect(w.reads).toEqual(['f1', 'f1']);
    release();
  });

  test('a key wanted while an older read is running gets its own read after it, never an answer from the older one', async () => {
    const w = world();
    const open = w.hold();
    const release = w.proof.watch(scope);
    await new Promise(resolve => setTimeout(resolve, 0));
    w.proof.want(['late'], scope);
    open();
    await settle();
    expect(w.reads).toEqual(['f1', 'f1']);
    expect(w.proof.state('late', scope)).toBe('closed');
    release();
  });

  test('a failed read leaves its keys as text, and the same keys do not read again until a change', async () => {
    const w = world();
    w.failing.add('f1');
    const release = w.proof.watch(scope);
    w.proof.want(['app'], scope);
    await settle();
    expect(w.reads).toEqual(['f1']);
    expect(w.proof.state('app', scope)).toBeUndefined();
    w.proof.want(['app'], scope);
    await settle();
    expect(w.reads).toEqual(['f1']);
    w.failing.clear();
    w.changed('f1');
    await settle();
    expect(w.proof.state('app', scope)).toBe('closed');
    release();
  });

  test('a failed read after a good one keeps what was proved and proves nothing new', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    w.proof.want(['dev', 'gone'], scope);
    await settle();
    expect(w.proof.state('gone', scope)).toBe('closed');
    w.failing.add('f1');
    w.proof.want(['fresh'], scope);
    await settle();
    expect(w.proof.state('fresh', scope)).toBeUndefined();
    expect(w.proof.state('dev', scope)).toBe('open');
    release();
  });

  test('when the connection comes back the lists are read again, once per watched ferret', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    w.proof.want(['dev'], scope);
    await settle();
    w.lists.get('f1')?.add('app');
    w.proof.want(['app'], scope);
    await settle();
    w.lists.get('f1')?.delete('app');
    w.recovered();
    await settle();
    expect(w.reads.length).toBe(3);
    expect(w.proof.state('app', scope)).toBe('closed');
    release();
  });

  test('a ferret nobody watches is never read, and the last release stops every listener', async () => {
    const w = world();
    w.proof.want(['x'], { ferret: 'f9' });
    await settle();
    expect(w.reads).toEqual([]);
    const one = w.proof.watch(scope);
    const two = w.proof.watch(scope);
    expect(w.listening()).toBe(2);
    one();
    expect(w.listening()).toBe(2);
    two();
    expect(w.listening()).toBe(0);
  });

  test('a read that ends after the release does not fill the list again', async () => {
    const w = world();
    const open = w.hold();
    const release = w.proof.watch(scope);
    await new Promise(resolve => setTimeout(resolve, 0));
    release();
    open();
    await settle();
    expect(w.proof.state('dev', scope)).toBeUndefined();
  });
});

describe('a failed read and a click that crosses a read', () => {
  test('a read that fails after a change takes the struck-through back to text, and a later good read restores it', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    w.proof.want(['gone'], scope);
    await settle();
    expect(w.proof.state('gone', scope)).toBe('closed');
    w.failing.add('f1');
    w.changed('f1');
    await settle();
    expect(w.proof.state('gone', scope)).toBeUndefined();
    w.failing.clear();
    w.changed('f1');
    await settle();
    expect(w.proof.state('gone', scope)).toBe('closed');
    release();
  });

  test('a click’s read that ends AFTER a newer list read is dropped, and never replaces it', async () => {
    const w = world();
    const release = w.proof.watch(scope);
    w.proof.want(['dev'], scope);
    await settle();
    // The click's read starts first and is slow; a change starts a newer read that answers at once.
    const open = w.slowNext();
    const clicked = w.proof.reread(scope);
    await new Promise(resolve => setTimeout(resolve, 0));
    w.lists.get('f1')?.add('app');
    w.proof.want(['app'], scope);
    await settle();
    expect(w.proof.state('app', scope)).toBe('open');
    open();
    await clicked;
    await settle();
    // The click's read saw a list WITHOUT `app` and ended last: it must not put that list back.
    expect(w.proof.state('app', scope)).toBe('open');
    release();
  });
});
