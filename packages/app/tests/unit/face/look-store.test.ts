import { describe, expect, test } from 'bun:test';
import {
  COMPUTER_KEY,
  LOOK_KEY,
  LookStore,
  OPENS_KEY,
  OPENS_WINDOW_MS,
  parseLook,
  STARTING_KEY,
} from '../../../src/face/app/look-store.ts';

/** The look of a device: which face, the one before it, and the ways back. Fake storage and a clock the test turns by hand. */

const FACE = (title: string): string =>
  `<!-- fy face 1 -->\n<title>${title}</title>\n<script type="fy/face">\nface(() => '<main></main>')\n</script>\n`;
const GARDEN = FACE('Garden');
const SINGLE = FACE('Single');

class FakeStorage {
  readonly data = new Map<string, string>();
  getItem = (key: string): string | null => this.data.get(key) ?? null;
  setItem = (key: string, value: string): void => void this.data.set(key, value);
  removeItem = (key: string): void => void this.data.delete(key);
}

const storeAt = (storage: FakeStorage | undefined, clock: { now: number }): LookStore =>
  new LookStore(storage, () => clock.now);

describe('a face becomes the look only by choose()', () => {
  test('a file the app cannot read changes nothing', () => {
    const store = storeAt(new FakeStorage(), { now: 1 });
    expect(store.choose('not a face')).toBe(false);
    expect(store.choose(`${GARDEN}<script>alert(1)</script>`)).toBe(false);
    expect(store.look()).toBeUndefined();
    expect(store.active()).toBeUndefined();
  });

  test('a reload, a start and a second page never choose one', () => {
    const storage = new FakeStorage();
    const first = storeAt(storage, { now: 1 });
    expect(first.decideStart('/app/')).toEqual({ mode: 'normal' });
    expect(storeAt(storage, { now: 2 }).look()).toBeUndefined();
  });

  test('it is kept on this device with the whole text, and a second page reads it back', () => {
    const storage = new FakeStorage();
    expect(storeAt(storage, { now: 1 }).choose(GARDEN)).toBe(true);
    expect(storeAt(storage, { now: 2 }).active()).toBe(GARDEN);
  });

  test('undo goes back to the face before, and to the Normal look when there was none', () => {
    const store = storeAt(new FakeStorage(), { now: 1 });
    store.choose(GARDEN);
    store.choose(SINGLE);
    expect(store.active()).toBe(SINGLE);
    store.undo();
    expect(store.active()).toBe(GARDEN);
    store.undo();
    expect(store.active()).toBeUndefined();
    expect(store.look()?.file).toBe(GARDEN);
  });

  test('choosing from the Normal look has no look before', () => {
    const store = storeAt(new FakeStorage(), { now: 1 });
    store.choose(GARDEN);
    store.turnOff();
    store.choose(SINGLE);
    store.undo();
    expect(store.active()).toBeUndefined();
  });

  test('Normal look keeps the face so Try again has something to try', () => {
    const store = storeAt(new FakeStorage(), { now: 1 });
    store.choose(GARDEN);
    store.turnOff();
    expect(store.active()).toBeUndefined();
    store.turnOn();
    expect(store.active()).toBe(GARDEN);
  });
});

describe('damaged or foreign values are no look', () => {
  test.each([
    ['not json', 'nope'],
    ['an array', '[]'],
    ['no file', JSON.stringify({ off: false })],
    ['a file that is not a face', JSON.stringify({ file: 'x', off: false })],
    ['no off', JSON.stringify({ file: GARDEN })],
    ['a previous that is not a face', JSON.stringify({ file: GARDEN, previous: 'x', off: false })],
  ])('%s', (_name, raw) => {
    expect(parseLook(raw)).toBeUndefined();
  });

  test('a stored look the app cannot read starts in the Normal look', () => {
    const storage = new FakeStorage();
    storage.setItem(LOOK_KEY, '{"file":"x","off":false}');
    expect(storeAt(storage, { now: 1 }).decideStart('/app/')).toEqual({ mode: 'normal' });
  });
});

describe('the way back after a freeze: the mark at the start', () => {
  test('a mark that was never taken away: the next start is NORMAL and says why', () => {
    const storage = new FakeStorage();
    const clock = { now: 1_000 };
    const first = storeAt(storage, clock);
    first.choose(GARDEN);
    expect(first.decideStart('/app/')).toEqual({ mode: 'face', file: GARDEN });
    first.markStarting();
    // The app is killed here: nothing takes the mark away.
    clock.now = 20_000;
    const second = storeAt(storage, clock);
    expect(second.decideStart('/app/')).toEqual({ mode: 'normal', note: 'did-not-end-well' });
    expect(second.active()).toBeUndefined();
    expect(storage.getItem(STARTING_KEY)).toBeNull();
    // And the start after THAT is normal too, until a person presses Try again.
    expect(storeAt(storage, clock).decideStart('/app/')).toEqual({ mode: 'normal' });
  });

  test('a mark taken away at an orderly goodbye leaves the next start in the face', () => {
    const storage = new FakeStorage();
    const first = storeAt(storage, { now: 1 });
    first.choose(GARDEN);
    first.markStarting();
    expect(storage.getItem(STARTING_KEY)).not.toBeNull();
    first.markEnded();
    expect(storeAt(storage, { now: 20_000 }).decideStart('/app/')).toEqual({ mode: 'face', file: GARDEN });
  });

  test('Try again after a bad start sets the face on again', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    store.markStarting();
    const next = storeAt(storage, { now: 50_000 });
    next.decideStart('/app/');
    next.turnOn();
    expect(next.active()).toBe(GARDEN);
  });
});

describe('three opens within a minute', () => {
  const opened = (storage: FakeStorage, at: number) => storeAt(storage, { now: at }).decideStart('/app/');

  test('the third open inside 60 s is the Normal look, with its sentence', () => {
    const storage = new FakeStorage();
    storeAt(storage, { now: 0 }).choose(GARDEN);
    expect(opened(storage, 1_000)).toEqual({ mode: 'face', file: GARDEN });
    expect(opened(storage, 20_000)).toEqual({ mode: 'face', file: GARDEN });
    expect(opened(storage, 40_000)).toEqual({ mode: 'normal', note: 'opened-three-times' });
    expect(storeAt(storage, { now: 41_000 }).active()).toBeUndefined();
  });

  test('three opens spread over more than a minute are fine', () => {
    const storage = new FakeStorage();
    storeAt(storage, { now: 0 }).choose(GARDEN);
    expect(opened(storage, 1_000)).toEqual({ mode: 'face', file: GARDEN });
    expect(opened(storage, 1_000 + OPENS_WINDOW_MS - 1)).toEqual({ mode: 'face', file: GARDEN });
    expect(opened(storage, 1_000 + OPENS_WINDOW_MS + 5_000)).toEqual({ mode: 'face', file: GARDEN });
  });

  test('the opens are only counted while a face is on', () => {
    const storage = new FakeStorage();
    for (let at = 0; at < 5; at += 1) expect(opened(storage, at)).toEqual({ mode: 'normal' });
    expect(storage.getItem(OPENS_KEY)).toBeNull();
  });
});

describe('/look', () => {
  test('opens the Normal look and keeps the face', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    expect(store.decideStart('/look')).toEqual({ mode: 'normal', note: 'address' });
    expect(store.active()).toBeUndefined();
    expect(store.look()?.file).toBe(GARDEN);
  });
});

describe('a browser that refuses storage', () => {
  test('the look holds for this page and nothing throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
      removeItem: () => {
        throw new Error('no');
      },
    };
    const store = new LookStore(broken, () => 1);
    expect(store.choose(GARDEN)).toBe(true);
    expect(store.active()).toBe(GARDEN);
    store.markStarting();
    store.markEnded();
    expect(store.decideStart('/app/').mode).toBe('face');
    store.turnOff();
    expect(store.active()).toBeUndefined();
  });

  test('no storage at all is the Normal look', () => {
    const store = new LookStore(undefined, () => 1);
    expect(store.decideStart('/app/')).toEqual({ mode: 'normal' });
  });
});

describe('listeners', () => {
  test('are told of every change', () => {
    const store = storeAt(new FakeStorage(), { now: 1 });
    let told = 0;
    const stop = store.subscribe(() => {
      told += 1;
    });
    store.choose(GARDEN);
    store.turnOff();
    store.turnOn();
    stop();
    store.undo();
    expect(told).toBe(3);
  });
});

describe('the computer a look came from', () => {
  test('is kept beside the look; the look goes when that computer is not in the list', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    store.keepComputer('d1');
    expect(store.computer()).toBe('d1');
    expect(store.forgetIfGone(['d1', 'd2'])).toBe(false);
    expect(store.look()).toBeDefined();
    expect(store.forgetIfGone(['d2'])).toBe(true);
    expect(store.look()).toBeUndefined();
    expect(store.computer()).toBeUndefined();
    expect(storage.getItem(COMPUTER_KEY)).toBeNull();
  });

  test('a look with no known computer stays; clear() takes the computer too', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    expect(store.forgetIfGone([])).toBe(false);
    store.keepComputer('d1');
    store.keepComputer(undefined);
    expect(store.computer()).toBeUndefined();
    store.keepComputer('d1');
    store.clear();
    expect(storage.getItem(COMPUTER_KEY)).toBeNull();
  });
});

describe('the computer of each file', () => {
  test('goes with its file: Undo brings back the look before with ITS computer, and a gone computer takes only its own look', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    store.keepComputer('d1');
    const other = FACE('Other');
    store.choose(other);
    store.keepComputer('d2');
    expect(store.computers()).toEqual({ file: 'd2', previous: 'd1' });
    // d1 goes: the look before goes alone, the look in use stays.
    expect(store.forgetIfGone(['d2'])).toBe(false);
    expect(store.look()).toEqual({ file: other, off: false });
    expect(store.computers()).toEqual({ file: 'd2' });
    // d2 goes: the look in use goes.
    expect(store.forgetIfGone(['d1'])).toBe(true);
    expect(store.look()).toBeUndefined();
  });

  test('Undo moves the computer back with the file', () => {
    const storage = new FakeStorage();
    const store = storeAt(storage, { now: 1 });
    store.choose(GARDEN);
    store.keepComputer('d1');
    store.choose(FACE('Other'));
    store.keepComputer('d2');
    store.undo();
    expect(store.look()?.file).toBe(GARDEN);
    expect(store.computers()).toEqual({ file: 'd1' });
  });
});

describe('two windows side by side', () => {
  const tabbed = (storage: FakeStorage, clock: { now: number }, tab: string): LookStore =>
    new LookStore(
      storage,
      () => clock.now,
      () => tab,
    );

  test('the mark of THIS tab is blamed however young (a reload by itself)', () => {
    const storage = new FakeStorage();
    const clock = { now: 100_000 };
    const first = tabbed(storage, clock, 'a');
    first.choose(GARDEN);
    first.markStarting();
    clock.now = 101_000;
    expect(tabbed(storage, clock, 'a').decideStart('/app/')).toEqual({ mode: 'normal', note: 'did-not-end-well' });
  });

  test('the mark of another tab a moment ago is a living window: no blame', () => {
    const storage = new FakeStorage();
    const clock = { now: 100_000 };
    const first = tabbed(storage, clock, 'a');
    first.choose(GARDEN);
    first.markStarting();
    clock.now = 101_000;
    expect(tabbed(storage, clock, 'b').decideStart('/app/')).toEqual({ mode: 'face', file: GARDEN });
  });

  test('the mark of another tab ten seconds old is blamed', () => {
    const storage = new FakeStorage();
    const clock = { now: 100_000 };
    const first = tabbed(storage, clock, 'a');
    first.choose(GARDEN);
    first.markStarting();
    clock.now = 110_000;
    expect(tabbed(storage, clock, 'b').decideStart('/app/')).toEqual({ mode: 'normal', note: 'did-not-end-well' });
  });
});
