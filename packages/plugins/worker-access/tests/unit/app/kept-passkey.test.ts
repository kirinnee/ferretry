import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { browserPasskeys } from '../../../app/lib/kept-passkey.ts';

/** What this page remembers of the passkey, and the browser it asks. The rows share one process: each puts back what it changed. */
const KEY = 'fy:worker-access:passkey';
const WORD = { text: 'fyk1_word', mark: '8F2C 11D0 A94E 77B3' };
const undo: (() => void)[] = [];
const put = (target: object, name: string, value: unknown): void => {
  const before = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
  undo.push(() => {
    if (before === undefined) Reflect.deleteProperty(target, name);
    else Object.defineProperty(target, name, before);
  });
};

const held = new Map<string, string>();
beforeEach(() => {
  held.clear();
  put(globalThis, 'location', { origin: 'https://app.example' });
  put(globalThis, 'localStorage', {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  });
});
afterEach(() => {
  for (const back of undo.splice(0).reverse()) back();
});

describe('what the page remembers', () => {
  test('nothing yet; then what was written, also for a page that is opened anew', () => {
    expect(browserPasskeys().store.read()).toBeUndefined();
    const kept = { id: 'b25l', offerAll: true, key: WORD };
    browserPasskeys().store.write(kept);
    expect([...held.keys()]).toEqual([KEY]);
    expect(browserPasskeys().store.read()).toEqual(kept);
  });

  test('a passkey another device made has an id and no word: none is made up', () => {
    browserPasskeys().store.write({ id: 'b25l' });
    expect(browserPasskeys().store.read()).toStrictEqual({ id: 'b25l' });
  });

  test.each([
    ['that is no JSON', '{', undefined],
    ['with no id', JSON.stringify({ key: WORD }), undefined],
    ['whose id is no text', JSON.stringify({ id: 7 }), undefined],
    ['with half a word', JSON.stringify({ id: 'b25l', key: { text: 'fyk1_word' } }), { id: 'b25l' }],
    ['with a wish that is not true', JSON.stringify({ id: 'b25l', offerAll: 'yes' }), { id: 'b25l' }],
  ])('a note %s: only what can be used of it is', (_, note, read) => {
    held.set(KEY, note);
    expect(browserPasskeys().store.read()).toStrictEqual(read);
  });

  test('a browser that keeps nothing: no error, and the next prompt offers every passkey', () => {
    const refuse = () => {
      throw new DOMException('no', 'SecurityError');
    };
    put(globalThis, 'localStorage', { getItem: refuse, setItem: refuse });
    const { store } = browserPasskeys();
    expect(() => store.write({ id: 'b25l' })).not.toThrow();
    expect(store.read()).toBeUndefined();
  });
});

describe('the browser itself', () => {
  test('is asked with just what it was given, and its answer comes back as it is', async () => {
    const asked: unknown[] = [];
    const made = { type: 'public-key', id: 'made' };
    const signed = { type: 'public-key', id: 'signed' };
    const answering = (name: string, answer: unknown) => async (options: unknown) => {
      asked.push([name, options]);
      return answer;
    };
    put(navigator, 'credentials', { create: answering('create', made), get: answering('get', signed) });
    const { credentials } = browserPasskeys();
    const create = { publicKey: { rp: { name: 'Ferretry' } } } as CredentialCreationOptions;
    const get = { publicKey: { rpId: 'app.example' } } as CredentialRequestOptions;
    expect(await credentials.create(create)).toBe(made as never);
    expect(await credentials.get(get)).toBe(signed as never);
    expect(asked).toEqual([
      ['create', create],
      ['get', get],
    ]);
  });

  test('gives its own address, and random bytes that are new each time', () => {
    const { origin, random } = browserPasskeys();
    expect(origin).toBe('https://app.example');
    const [first, second] = [random(32), random(32)];
    expect([first.length, second.length]).toEqual([32, 32]);
    expect(first).not.toEqual(second);
  });
});
