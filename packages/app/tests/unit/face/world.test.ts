import { describe, expect, test } from 'bun:test';
import { FACE_LIMITS, faceWorldProblem } from '../../../src/fy-render/bounds.ts';
import { FaceFeedHub, type FaceFeedFerret, type FaceFeedSnapshot, isFaceFeed } from '../../../src/face/app/feed.ts';
import { type FaceView, harnessFamily, WorldMaker } from '../../../src/face/app/world.ts';

/** What goes over the port: five facts per ferret, a made-up number, a callsign of ours or "Ferret N". Nothing a person typed. */

const VIEW: FaceView = { width: 1280, height: 800, phone: false, dark: false, still: false };
const NOW = Date.parse('2026-12-24T10:00:00Z');

const row = (key: string, over: Partial<FaceFeedFerret> = {}): FaceFeedFerret => ({
  key,
  name: 'wren',
  state: 'working',
  since: NOW - 12 * 60_000,
  harness: 'claude-code',
  ...over,
});

const snapshot = (ferrets: readonly FaceFeedFerret[], over: Partial<FaceFeedSnapshot> = {}): FaceFeedSnapshot => ({
  ferrets,
  needsYou: 0,
  needsKnown: true,
  asks: new Map(),
  realAsk: false,
  ...over,
});

const onTheList = (name: string): boolean => name === 'wren' || name === 'otter';

describe('the world made from the feed', () => {
  test('numbers are made up, start at 1, and stay the same for a ferret', () => {
    const maker = new WorldMaker(onTheList);
    const first = maker.make(snapshot([row('real-aaa'), row('real-bbb')]), VIEW, undefined, NOW);
    expect(first?.ferrets.map(f => f.id)).toEqual([1, 2]);
    const again = maker.make(snapshot([row('real-bbb'), row('real-ccc')]), VIEW, undefined, NOW);
    expect(again?.ferrets.map(f => f.id)).toEqual([2, 3]);
    expect(maker.keyOf(2)).toBe('real-bbb');
    expect(maker.keyOf(99)).toBeUndefined();
  });

  test('no real id, title, folder or branch is in what goes out', () => {
    const maker = new WorldMaker(onTheList);
    const world = maker.make(
      snapshot([row('real-id-9f3a', { name: 'acme-lawsuit-draft', harness: 'acme-claude-runtime' })], {
        asks: new Map([['real-id-9f3a', 2]]),
      }),
      VIEW,
      'real-id-9f3a',
      NOW,
    );
    const wire = JSON.stringify(world);
    for (const marked of ['real-id-9f3a', 'acme', 'lawsuit', 'draft', 'runtime']) expect(wire).not.toContain(marked);
    expect(world?.ferrets[0]).toEqual({
      id: 1,
      name: 'Ferret 1',
      state: 'working',
      minutes: 12,
      harness: 'claude',
      asks: 2,
    });
    expect(world?.open).toBe(1);
  });

  test('a callsign on our list passes, in display casing; before the list is loaded everybody is Ferret N', () => {
    const loaded = new WorldMaker(onTheList).make(
      snapshot([row('a', { name: 'wren' }), row('b', { name: 'mary-jane' })]),
      VIEW,
      undefined,
      NOW,
    );
    expect(loaded?.ferrets.map(f => f.name)).toEqual(['Wren', 'Ferret 2']);
    const notYet = new WorldMaker(() => false).make(snapshot([row('a', { name: 'wren' })]), VIEW, undefined, NOW);
    expect(notYet?.ferrets[0]?.name).toBe('Ferret 1');
  });

  test('a lead is named only when it is in the list; a helper of an unlisted lead has none', () => {
    const maker = new WorldMaker(onTheList);
    const world = maker.make(
      snapshot([row('lead'), row('help', { lead: 'lead' }), row('lost', { lead: 'gone' })]),
      VIEW,
      undefined,
      NOW,
    );
    expect(world?.ferrets.map(f => f.helperOf)).toEqual([undefined, 1, undefined]);
  });

  test('a ferret cannot be its own lead', () => {
    const world = new WorldMaker(onTheList).make(snapshot([row('a', { lead: 'a' })]), VIEW, undefined, NOW);
    expect(world?.ferrets[0]?.helperOf).toBeUndefined();
  });

  test('open names only a ferret that is in the world', () => {
    const maker = new WorldMaker(onTheList);
    expect(maker.make(snapshot([row('a')]), VIEW, 'nobody', NOW)?.open).toBeUndefined();
    expect(maker.make(snapshot([row('a')]), VIEW, 'a', NOW)?.open).toBe(1);
  });

  test('minutes are whole and never negative', () => {
    const maker = new WorldMaker(onTheList);
    const world = maker.make(
      snapshot([row('a', { since: NOW + 5 * 60_000 }), row('b', { since: NOW - 119_999 })]),
      VIEW,
      undefined,
      NOW,
    );
    expect(world?.ferrets.map(f => f.minutes)).toEqual([0, 1]);
  });

  test("at most the seam's limit of ferrets, the first ones", () => {
    const many = Array.from({ length: FACE_LIMITS.ferrets + 30 }, (_, index) => row(`k${index}`));
    const world = new WorldMaker(onTheList).make(snapshot(many), VIEW, undefined, NOW);
    expect(world?.ferrets).toHaveLength(FACE_LIMITS.ferrets);
    expect(world !== undefined && faceWorldProblem(world)).toBeUndefined();
  });

  test('a world the seam refuses is not made', () => {
    const maker = new WorldMaker(onTheList);
    expect(maker.make(snapshot([row('a')]), { ...VIEW, width: 0 }, undefined, NOW)).toBeUndefined();
    expect(maker.make(snapshot([row('a', { state: 'bad' as never })]), VIEW, undefined, NOW)).toBeUndefined();
  });

  test('the needs-you count and the view reach the face', () => {
    const world = new WorldMaker(onTheList).make(
      snapshot([], { needsYou: 3 }),
      { ...VIEW, phone: true, dark: true, still: true },
      undefined,
      NOW,
    );
    expect(world).toMatchObject({ needsYou: 3, phone: true, dark: true, still: true, ferrets: [] });
  });

  test('harness words become one of three families', () => {
    expect(harnessFamily('claude-code')).toBe('claude');
    expect(harnessFamily('Codex')).toBe('codex');
    expect(harnessFamily('my-private-thing')).toBe('other');
    expect(harnessFamily('')).toBe('other');
  });
});

describe('the feed hub', () => {
  test('tells followers once per change and keeps the last of each plugin', () => {
    const hub = new FaceFeedHub();
    let told = 0;
    hub.subscribe(() => {
      told += 1;
    });
    hub.ferrets([row('a')]);
    hub.needsYou(2);
    hub.needsYou(2);
    hub.needsYou(-4);
    hub.asks(new Map([['a', 1]]));
    hub.realAsk(true);
    hub.realAsk(true);
    expect(told).toBe(5);
    expect(hub.snapshot()).toMatchObject({ needsYou: 0, realAsk: true });
    expect(hub.snapshot().ferrets).toHaveLength(1);
  });

  test('is the prop a panel recognises, and nothing else is', () => {
    expect(isFaceFeed(new FaceFeedHub())).toBe(true);
    expect(isFaceFeed({})).toBe(false);
    expect(isFaceFeed(null)).toBe(false);
    expect(isFaceFeed({ ferrets: () => 1, needsYou: () => 1, asks: () => 1 })).toBe(false);
  });
});

describe('a count that is not known', () => {
  test('is not "nothing": needsKnown is false until Asks answers, and goes false again when it cannot say', () => {
    const hub = new FaceFeedHub();
    expect(hub.snapshot()).toMatchObject({ needsYou: 0, needsKnown: false });
    hub.needsYou(0);
    expect(hub.snapshot()).toMatchObject({ needsYou: 0, needsKnown: true });
    hub.needsYou(3);
    hub.needsYou(undefined);
    expect(hub.snapshot()).toMatchObject({ needsYou: 0, needsKnown: false });
  });
});
