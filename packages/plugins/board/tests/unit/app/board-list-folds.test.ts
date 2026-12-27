import { afterEach, describe, expect, it } from 'bun:test';
import { BoardListFolds, type FoldStorage } from '../../../app/lib/board-list-folds.ts';

const KEY = 'fy-board-list-folds-v1';
const memory = (start: string | null = null) => {
  const held = new Map<string, string>(start === null ? [] : [[KEY, start]]);
  const storage: FoldStorage = {
    getItem: key => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
  };
  return { held, storage };
};

describe('the folds this device chose in the List', () => {
  it('starts with nothing chosen, keeps a choice per board, writes it, and tells its listeners once', () => {
    const { held, storage } = memory();
    const folds = new BoardListFolds(storage);
    expect(folds.snapshot()).toEqual({});
    const heard: number[] = [];
    const stop = folds.subscribe(() => heard.push(1));
    folds.set('all', 'done', false);
    folds.set('all', 'done', false);
    folds.set('P1', 'spec', true);
    expect(folds.snapshot()).toEqual({ all: { done: false }, P1: { spec: true } });
    expect(JSON.parse(held.get(KEY) ?? '{}')).toEqual({ all: { done: false }, P1: { spec: true } });
    expect(heard).toHaveLength(2);
    stop();
    folds.set('P1', 'spec', false);
    expect(heard).toHaveLength(2);
  });

  it('reads what a stored value that is not an object of objects of booleans says as nothing chosen, and keeps the good parts', () => {
    for (const raw of ['not json', '[]', '7', 'null'])
      expect(new BoardListFolds(memory(raw).storage).snapshot()).toEqual({});
    const mixed = JSON.stringify({ all: { done: true, spec: 'yes' }, bad: [1], worse: 3 });
    expect(new BoardListFolds(memory(mixed).storage).snapshot()).toEqual({ all: { done: true } });
  });

  it('holds a choice for the rest of the tab when the storage refuses to read or to write', () => {
    const refusing: FoldStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const folds = new BoardListFolds(refusing);
    expect(folds.snapshot()).toEqual({});
    folds.set('all', 'done', false);
    expect(folds.snapshot()).toEqual({ all: { done: false } });
  });

  it('works with no storage at all', () => {
    const folds = new BoardListFolds(undefined);
    folds.set('all', 'done', false);
    expect(folds.snapshot()).toEqual({ all: { done: false } });
  });
});

describe('the browser storage a memory without an injected one reads', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  afterEach(() => {
    if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage');
    else Object.defineProperty(globalThis, 'localStorage', original);
  });
  const use = (value: unknown) =>
    Object.defineProperty(globalThis, 'localStorage', { value, configurable: true, writable: true });

  it('takes localStorage when it is whole, and none when it is missing, half there, or throws', () => {
    const held = new Map<string, string>([[KEY, JSON.stringify({ all: { done: false } })]]);
    use({
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
    });
    expect(new BoardListFolds().snapshot()).toEqual({ all: { done: false } });
    use({ getItem: () => null });
    expect(new BoardListFolds().snapshot()).toEqual({});
    use(undefined);
    expect(new BoardListFolds().snapshot()).toEqual({});
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new Error('blocked');
      },
    });
    expect(new BoardListFolds().snapshot()).toEqual({});
  });
});
