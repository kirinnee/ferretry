import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import {
  askedThing,
  askThing,
  closeThing,
  forgetOpenThings,
  MAX_OPEN,
  openThing,
  openThings,
  openThingsKey,
  parseThings,
  subscribeOpenThings,
} from '../../../app/features/project-side/open-things.ts';
import { type PullThing, thingId } from '../../../app/lib/thing.ts';

// These rows need a page's window; alone, no other file has made one yet.
ensureDom();

const PROJECT = '11111111-1111-4111-8111-111111111111';
const pull = (number: number): PullThing => ({ kind: 'pull', project: PROJECT, owner: 'octo', name: 'demo', number });
const ids = (ferret = 'f1') => openThings('studio', ferret).things.map(thingId);

afterEach(() => {
  forgetOpenThings('studio');
  forgetOpenThings('laptop');
});

describe('what a ferret has open beside its chat', () => {
  it('opens each thing once, in the order they were opened, and closes one', () => {
    openThing('studio', 'f1', pull(1));
    openThing('studio', 'f1', pull(2));
    openThing('studio', 'f1', { ...pull(1), at: { comment: 'issuecomment-3' } });
    expect(ids()).toEqual([thingId(pull(1)), thingId(pull(2))]);
    expect(openThings('studio', 'f1').things[0]).toMatchObject({ at: { comment: 'issuecomment-3' } });
    closeThing('studio', 'f1', thingId(pull(1)));
    expect(ids()).toEqual([thingId(pull(2))]);
  });

  it('counts how often a thing is asked for, so the same comment is gone to again', () => {
    const id = openThing('studio', 'f1', pull(1));
    openThing('studio', 'f1', pull(1));
    expect(openThings('studio', 'f1').asked.get(id)).toBe(2);
  });

  it('knows where in the panel a thing was pressed, and forgets that when it is asked for from outside or that page is closed', () => {
    const first = openThing('studio', 'f1', pull(1), '');
    const second = openThing('studio', 'f1', pull(2), first);
    expect([...openThings('studio', 'f1').from]).toEqual([
      [first, ''],
      [second, first],
    ]);
    // A thing pressed on its own page leads back where it did.
    openThing('studio', 'f1', pull(1), first);
    expect(openThings('studio', 'f1').from.get(first)).toBe('');
    closeThing('studio', 'f1', first);
    expect(openThings('studio', 'f1').from.has(second)).toBe(false);
    openThing('studio', 'f1', pull(3), '');
    openThing('studio', 'f1', pull(3));
    expect(openThings('studio', 'f1').from.has(thingId(pull(3)))).toBe(false);
  });

  it('keeps at most a dozen: the one opened longest ago goes', () => {
    for (let number = 1; number <= MAX_OPEN + 1; number += 1) openThing('studio', 'f1', pull(number));
    expect(ids()).toHaveLength(MAX_OPEN);
    expect(ids()).not.toContain(thingId(pull(1)));
  });

  it('is kept on the device as addresses only, for one ferret of one machine', () => {
    openThing('studio', 'f1', { ...pull(1), at: { comment: 'issuecomment-3' } });
    const kept = window.localStorage.getItem(openThingsKey('studio', 'f1'));
    expect(JSON.parse(kept ?? '')).toEqual([pull(1)]);
    expect(ids('f2')).toEqual([]);
    expect(openThings('laptop', 'f1').things).toEqual([]);
    closeThing('studio', 'f1', thingId(pull(1)));
    expect(window.localStorage.getItem(openThingsKey('studio', 'f1'))).toBeNull();
  });

  it('trusts nothing stored that is not exactly a list of addresses', () => {
    expect(parseThings(JSON.stringify([pull(9)]))).toEqual([pull(9)]);
    for (const text of [
      null,
      '{',
      JSON.stringify(pull(9)),
      JSON.stringify([{ ...pull(9), project: 'x' }]),
      JSON.stringify([{ ...pull(9), number: -1 }]),
      JSON.stringify([{ ...pull(9), name: '..' }]),
      JSON.stringify([{ ...pull(9), kind: 'other' }]),
    ])
      expect(parseThings(text)).toEqual([]);
  });

  it('follows another window: its new address comes, what is open in both keeps its place here', () => {
    openThing('studio', 'f1', { ...pull(1), at: { comment: 'issuecomment-3' } });
    let told = 0;
    const stop = subscribeOpenThings(() => {
      told += 1;
    });
    const key = openThingsKey('studio', 'f1');
    window.localStorage.setItem(key, JSON.stringify([pull(1), pull(2)]));
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }));
    expect(told).toBe(0);
    window.dispatchEvent(new StorageEvent('storage', { key }));
    expect(told).toBe(1);
    expect(openThings('studio', 'f1').things).toEqual([{ ...pull(1), at: { comment: 'issuecomment-3' } }, pull(2)]);
    stop();
  });

  it('a pressed thing waits for the panel under the id the shell carries', () => {
    const id = askThing(pull(5));
    expect(askedThing(id)).toEqual(pull(5));
    expect(askedThing('nothing')).toBeUndefined();
  });

  it('nothing is open where there is no machine or no ferret', () => {
    expect(openThings(undefined, 'f1').things).toEqual([]);
    expect(openThings('studio', undefined).things).toEqual([]);
  });
});
