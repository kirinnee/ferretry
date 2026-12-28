import { describe, expect, test } from 'bun:test';
import { DeviceLayoutStore, storedOverrides } from '../../../src/layout/device-layout.ts';
import { DEFAULT_LAYOUT } from '../../../src/layout/layout.ts';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';

/**
 * ONE KEY PUT BACK (`DeviceLayoutStore.restore`): what the chat's setting card needs for Undo. `set` and `reset` can add a key
 * and drop them all, and neither can give back "this device had no key here".
 */
describe('DeviceLayoutStore.restore', () => {
  test('a key this device never had is removed again, and a record with nothing left is gone, as it was', () => {
    const storage = memoryStore();
    const store = new DeviceLayoutStore(storage);
    expect(store.valueAt('phone.nav.side')).toBeUndefined();
    expect(store.set(DEFAULT_LAYOUT, 'phone.nav.side', 'bottom')).toBeUndefined();
    expect(store.valueAt('phone.nav.side')).toBe('bottom');
    expect(Object.keys(storage.entries())).toEqual([APP_STORAGE.layout]);
    store.restore('phone.nav.side', undefined);
    expect(store.snapshot()).toEqual({});
    expect(storage.entries()).toEqual({});
  });

  test('a key it had is given back, and no other key moves', () => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({ density: 'compact', nav: { side: 'left' }, phone: { nav: { side: 'left' } } }),
    );
    const store = new DeviceLayoutStore(storage);
    store.set(DEFAULT_LAYOUT, 'phone.nav.side', 'bottom');
    store.restore('phone.nav.side', 'left');
    expect(store.snapshot()).toEqual({ density: 'compact', nav: { side: 'left' }, phone: { nav: { side: 'left' } } });
    // A key the person set elsewhere in between is not Undo's to take.
    store.set(DEFAULT_LAYOUT, 'density', 'comfortable');
    store.restore('phone.nav.side', undefined);
    expect(store.snapshot()).toEqual({ density: 'comfortable', nav: { side: 'left' } });
  });

  test('an object the removal leaves empty goes with it, deepest first, and the others stay', () => {
    const store = new DeviceLayoutStore(memoryStore());
    store.set(DEFAULT_LAYOUT, 'phone.nav.side', 'bottom');
    store.set(DEFAULT_LAYOUT, 'phone.density', 'compact');
    store.restore('phone.nav.side', undefined);
    expect(store.snapshot()).toEqual({ phone: { density: 'compact' } });
  });

  test('tells its listeners, and a removal of a key that is not there changes nothing', () => {
    const store = new DeviceLayoutStore(memoryStore());
    let told = 0;
    store.subscribe(() => {
      told += 1;
    });
    store.set(DEFAULT_LAYOUT, 'density', 'compact');
    store.restore('density', undefined);
    expect(told).toBe(2);
    store.restore('phone.nav.side', undefined);
    expect(store.snapshot()).toEqual({});
  });

  test('a value that is no layout’s is refused with a sentence and nothing is written', () => {
    const storage = memoryStore();
    const store = new DeviceLayoutStore(storage);
    expect(() => store.restore('nav.side', 'diagonal')).toThrow('could not put it back');
    expect(store.snapshot()).toEqual({});
    expect(storage.entries()).toEqual({});
  });
});
