import { afterEach, describe, expect, test } from 'bun:test';
import { Profiler } from 'react';
import {
  createReferenceAnswers,
  Markdown,
  proofTokensOf,
  type ReferenceProof,
  type ReferenceProofAnswer,
  referenceProofProps,
  useReferenceAnswers,
} from '../../../src/index.ts';
import { ensureDom, interact, type Mounted, mount } from '../../../src/testing/index.ts';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** A machine-wide proof that counts what it was asked. `set` changes an answer and says so. */
const fakeProof = (initial: Record<string, ReferenceProofAnswer['state']>, href?: (key: string) => string) => {
  const listeners = new Set<() => void>();
  let known: Record<string, ReferenceProofAnswer['state']> = {};
  const events: string[] = [];
  const opened: string[] = [];
  const proof: ReferenceProof = {
    scope: 'machine',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      events.push('watch');
      known = initial;
      return () => events.push('release');
    },
    prove: key => {
      const state = known[key];
      return state === undefined ? undefined : { key, state };
    },
    ...(href === undefined ? {} : { href }),
    open: key => {
      opened.push(key);
    },
  };
  return {
    proof,
    events,
    opened,
    set: (next: Record<string, ReferenceProofAnswer['state']>) => {
      known = next;
      for (const listener of [...listeners]) listener();
    },
  };
};

/** A timer that runs at once: the linger has its own tests. */
const immediate = (run: () => void): number => {
  run();
  return 0;
};

describe('createReferenceAnswers: a read starts only for a text that holds its kind', () => {
  test('a text with no token of the kind starts nothing; the first that has one starts one read; the last to leave gives it back', () => {
    const board = fakeProof({ F1: 'open' });
    // The linger has its own tests (reference-linger.test.ts): here the last text gives the read back at once.
    const answers = createReferenceAnswers({ task: board.proof }, 'f1', {
      set: immediate,
      clear: () => undefined,
    });
    const none = answers.demand('hello there, nothing to link');
    expect(board.events).toEqual([]);
    const first = answers.demand('see &F1');
    const second = answers.demand('and &F1 again');
    expect(board.events).toEqual(['watch']);
    first();
    expect(board.events).toEqual(['watch']);
    second();
    second();
    expect(board.events).toEqual(['watch', 'release']);
    none();
  });

  test('a kind nobody proves is never watched and has no key', () => {
    const answers = createReferenceAnswers({}, 'f1');
    expect(answers.keyFor('see &F1 and ^A3')).toBe('');
    answers.demand('see &F1')();
  });

  test('the key moves only when the answer to a token of that text moves', () => {
    const board = fakeProof({ F1: 'open' });
    const answers = createReferenceAnswers({ task: board.proof }, 'f1');
    answers.demand('see &F1')();
    const watching = answers.demand('see &F1');
    const f1 = answers.keyFor('see &F1');
    const f2 = answers.keyFor('see &F2');
    const plain = answers.keyFor('nothing here');
    board.set({ F1: 'open', F2: 'open' });
    expect(answers.keyFor('see &F1')).toBe(f1);
    expect(answers.keyFor('see &F2')).not.toBe(f2);
    expect(answers.keyFor('nothing here')).toBe(plain);
    watching();
  });
});

describe('a transcript does not draw again for an answer it does not use', () => {
  test('200 messages, one card appears: only the message that names it draws again', async () => {
    const board = fakeProof({ F1: 'open' });
    const answers = createReferenceAnswers({ task: board.proof }, 'f1');
    const props = referenceProofProps({
      daemonId: 'd1',
      ferret: 'f1',
      proofs: { task: board.proof },
      onNavigate: undefined,
    });
    const draws = new Map<number, number>();
    const texts = Array.from({ length: 200 }, (_, index) =>
      index === 3 ? 'ship &F2 today' : index === 4 ? 'ship &F1 today' : `message ${index} with no reference`,
    );
    view = await mount(
      <div>
        {texts.map((text, index) => (
          <Profiler
            id={String(index)}
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
            key={index}
            onRender={() => draws.set(index, (draws.get(index) ?? 0) + 1)}
          >
            <Markdown {...props} referenceAnswers={answers} text={text} />
          </Profiler>
        ))}
      </div>,
    );
    const before = new Map(draws);
    expect(board.events).toEqual(['watch']);
    await interact(async () => board.set({ F1: 'open', F2: 'open' }));
    const moved = [...draws].filter(([index, count]) => count !== before.get(index)).map(([index]) => index);
    expect(moved).toEqual([3]);
  });
});

describe('useReferenceAnswers', () => {
  test('without answers it is the empty key and starts nothing', async () => {
    const seen: string[] = [];
    function Probe() {
      seen.push(useReferenceAnswers(undefined, 'see &F1'));
      return null;
    }
    view = await mount(<Probe />);
    expect(seen).toEqual(['']);
  });
});

describe('referenceProofProps: prove again at the click, open by address, never open what went away', () => {
  test('a task proves, carries its address and opens through navigation', () => {
    const board = fakeProof({ F1: 'open' }, key => `/d/d1/board/${key}`);
    const navigated: string[] = [];
    const answers = createReferenceAnswers({ task: board.proof }, 'f1');
    answers.demand('&F1');
    const props = referenceProofProps({
      daemonId: 'd1',
      ferret: 'f1',
      proofs: { task: board.proof },
      onNavigate: to => navigated.push(to),
    });
    expect(props.taskReferenceResolver?.('F1')).toBe(true);
    expect(props.taskReferenceResolver?.('F9')).toBe(false);
    expect(props.taskHref?.('F1')).toBe('/d/d1/board/F1');
    props.onTaskOpen?.('F1');
    expect(navigated).toEqual(['/d/d1/board/F1']);
    board.set({});
    props.onTaskOpen?.('F1');
    expect(navigated).toEqual(['/d/d1/board/F1']);
  });

  test('a kind with no proof adds no prop', () => {
    const props = referenceProofProps({ daemonId: 'd1', ferret: 'f1', proofs: {}, onNavigate: undefined });
    expect(props).toEqual({});
  });

  test('a thing its provider can show beside the text is shown there, and opens by its address where it cannot', () => {
    const asks = fakeProof({ A3: 'open' }, key => `/ask/${key}`);
    const navigated: string[] = [];
    const here: unknown[] = [];
    let can = true;
    const proof = { ...asks.proof, here: (key: string, scope: unknown) => (here.push([key, scope]), can) };
    createReferenceAnswers({ attention: proof }, 'f1').demand('^A3');
    const props = referenceProofProps({
      daemonId: 'd1',
      ferret: 'f1',
      proofs: { attention: proof },
      onNavigate: to => navigated.push(to),
    });
    props.onAgendaOpen?.('A3');
    expect([here, navigated]).toEqual([[['A3', { ferret: 'f1' }]], []]);
    can = false;
    props.onAgendaOpen?.('A3');
    expect(navigated).toEqual(['/ask/A3']);
  });

  test('a terminal and a page are one surface answer: open, proved closed, or no evidence', () => {
    const terminals = fakeProof({ dev: 'open', old: 'closed' });
    const opened: string[] = [];
    const answers = createReferenceAnswers({ terminal: terminals.proof }, 'f1');
    answers.demand('%terminal:dev');
    const props = referenceProofProps({
      daemonId: 'd1',
      ferret: 'f1',
      proofs: { terminal: terminals.proof },
      onNavigate: undefined,
    });
    const resolve = props.surfaceReferenceResolver;
    expect(resolve?.({ kind: 'surface', surface: 'terminal', key: 'dev' })).toEqual({
      state: 'open',
      daemonId: 'd1',
      sessionId: 'f1',
      surface: 'terminal',
      key: 'dev',
    });
    expect(resolve?.({ kind: 'surface', surface: 'terminal', key: 'old' })).toEqual({ state: 'closed' });
    expect(resolve?.({ kind: 'surface', surface: 'terminal', key: 'never' })).toBeUndefined();
    // no page proof here: not proved either way, so plain text
    expect(resolve?.({ kind: 'surface', surface: 'browser', key: 'app' })).toBeUndefined();
    expect(resolve?.({ kind: 'surface', surface: 'attachment', key: 'att_1/a.pdf' })).toBeUndefined();
    props.onSurfaceOpen?.({ kind: 'surface', daemonId: 'd1', sessionId: 'f1', surface: 'terminal', key: 'dev' });
    expect(terminals.opened).toEqual(['dev']);
    expect(opened).toEqual([]);
  });
});

describe('a chat of any size parses each of its texts once (N9)', () => {
  test('300 texts of 2,000 characters and ten notices from the proofs: each text is parsed once, by its own reader', async () => {
    const board = fakeProof({ F1: 'open' });
    const answers = createReferenceAnswers({ task: board.proof }, 'f1');
    let parsed = 0;
    const parse = (text: string) => {
      parsed += 1;
      return proofTokensOf(text);
    };
    function Reader({ text }: { readonly text: string }) {
      useReferenceAnswers(answers, text, parse);
      return null;
    }
    const texts = Array.from(
      { length: 300 },
      (_, index) => `${`message ${index} `.repeat(200).slice(0, 1_990)} and &F1`,
    );
    view = await mount(
      <div>
        {texts.map(text => (
          <Reader key={text} text={text} />
        ))}
      </div>,
    );
    expect(parsed).toBe(300);
    for (let notice = 0; notice < 10; notice += 1)
      await interact(() => board.set({ F1: 'open', [`F${notice + 2}`]: 'open' }));
    expect(parsed).toBe(300);
  });
});
