import { expect, test } from 'bun:test';
import { HomeMachine } from '../../../src/hooks/home-machine.ts';
import type { KeyValueStore } from '../../../src/storage/records.ts';

const memory = (): KeyValueStore & { readonly data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
};

test('one paired machine is home with nothing to choose; several have none until one is picked', () => {
  let paired = ['a'];
  const home = new HomeMachine(null, () => paired);
  expect(home.get()).toBe('a');
  expect(home.needsChoice()).toBe(false);
  paired = ['a', 'b'];
  expect(home.get()).toBeUndefined();
  expect(home.needsChoice()).toBe(true);
  home.choose('b');
  expect(home.get()).toBe('b');
  expect(home.needsChoice()).toBe(false);
  paired = [];
  expect(home.get()).toBeUndefined();
  expect(home.needsChoice()).toBe(false);
});

test('a machine this device has not paired cannot be picked, and an unpaired pick stops being home', () => {
  let paired = ['a', 'b'];
  const home = new HomeMachine(null, () => paired);
  home.choose('stranger');
  expect(home.get()).toBeUndefined();
  home.choose('a');
  paired = ['b'];
  // One machine left: that one is home, whatever was picked.
  expect(home.get()).toBe('b');
  paired = ['b', 'c'];
  expect(home.get()).toBeUndefined();
  home.choose(undefined);
  expect(home.get()).toBeUndefined();
});

test('removing the chosen home clears the stored choice, so pairing it again asks again', () => {
  const store = memory();
  let paired = ['a', 'b'];
  const home = new HomeMachine(store, () => paired);
  home.choose('a');
  home.setLayoutOn(true);
  paired = ['b'];
  expect(home.get()).toBe('b');
  paired = ['b', 'a'];
  expect(home.get(), 'a is paired again but was not chosen again').toBeUndefined();
  expect(home.needsChoice()).toBe(true);
  expect(home.layoutOn(), 'the layout switch is a separate choice and stays').toBe(true);
  expect(new HomeMachine(store, () => ['a', 'b']).get(), 'cleared in the browser too').toBeUndefined();
  // Everything gone, then one machine back, then a second: the old pick does not come back.
  home.choose('a');
  paired = [];
  expect(home.get()).toBeUndefined();
  paired = ['a'];
  expect(home.get()).toBe('a');
  paired = ['a', 'b'];
  expect(home.get()).toBeUndefined();
});

test('the choice and the layout switch are kept in this browser and read back, and bad stored data reads as none', () => {
  const store = memory();
  const first = new HomeMachine(store, () => ['a', 'b']);
  first.choose('a');
  first.setLayoutOn(true);
  const second = new HomeMachine(store, () => ['a', 'b']);
  expect(second.get()).toBe('a');
  expect(second.layoutOn()).toBe(true);
  second.setLayoutOn(false);
  second.choose(undefined);
  expect(store.data.size).toBe(0);
  store.data.set('fy:app:home-machine', '{"format":1,"value":{"home":3}}');
  expect(new HomeMachine(store, () => ['a', 'b']).get()).toBeUndefined();
  store.data.set('fy:app:home-machine', 'not json');
  expect(new HomeMachine(store, () => ['a', 'b']).layoutOn()).toBe(false);
});

test('another tab changing it is taken on, and listeners hear every change', () => {
  const store = memory();
  const mine = new HomeMachine(store, () => ['a', 'b']);
  const other = new HomeMachine(store, () => ['a', 'b']);
  const heard: number[] = [];
  const stop = mine.subscribe(() => heard.push(mine.version()));
  expect(mine.get()).toBeUndefined();
  other.choose('b');
  mine.adopt();
  mine.adopt();
  expect(mine.get()).toBe('b');
  mine.setLayoutOn(true);
  stop();
  mine.setLayoutOn(false);
  expect(heard).toEqual([1, 2]);
});
