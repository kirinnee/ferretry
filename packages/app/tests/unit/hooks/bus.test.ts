import { expect, test } from 'bun:test';
import { BREAKER_FAILS, BREAKER_PAUSE_MS, HookBus, type HookRequest } from '../../../src/hooks/bus.ts';

const text = [{ kind: 'text' as const, text: 'tidy' }];

function rig(reply: (request: HookRequest, bus: HookBus) => void) {
  let clock = 0;
  const bus = new HookBus(() => clock);
  const posted: HookRequest[] = [];
  const detach = bus.attach('d', 'notes', {
    post: request => {
      posted.push(request);
      reply(request, bus);
    },
  });
  return { bus, posted, detach, tick: (ms: number) => (clock += ms) };
}

test('a post-processor answers with display spans, checked before they are drawn', async () => {
  const s = rig((request, bus) => bus.answer(request.id, text));
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'raw')).toEqual(text);
  expect(s.posted).toEqual([{ id: 0, hook: 'post-process', decl: 'tidy', text: 'raw' }]);
});

test('a plugin that never answers is dropped at the limit, and a late answer is ignored', async () => {
  const s = rig(() => undefined);
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'raw', 5)).toBeUndefined();
  s.bus.answer(0, text);
  s.bus.answer(99, text);
});

test('a malformed answer or a throwing host is dropped the same way', async () => {
  const bad = rig((request, bus) => bus.answer(request.id, [{ kind: 'link', text: 'x', href: 'javascript:1' }]));
  expect(await bad.bus.postProcess('d', 'notes', 'tidy', 'raw')).toBeUndefined();
  const throwing = new HookBus();
  throwing.attach('d', 'notes', {
    post: () => {
      throw new Error('frame gone');
    },
  });
  expect(await throwing.postProcess('d', 'notes', 'tidy', 'raw')).toBeUndefined();
});

test('a plugin that fails three asks in a row rests, then is asked again', async () => {
  let answer = false;
  const s = rig((request, bus) => (answer ? bus.answer(request.id, text) : undefined));
  for (let index = 0; index < BREAKER_FAILS; index += 1)
    expect(await s.bus.postProcess('d', 'notes', 'tidy', 'a', 1)).toBeUndefined();
  expect(s.bus.available('d', 'notes')).toBe(false);
  answer = true;
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'a')).toBeUndefined();
  expect(s.posted).toHaveLength(BREAKER_FAILS);
  s.tick(BREAKER_PAUSE_MS + 1);
  expect(s.bus.available('d', 'notes')).toBe(true);
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'a')).toEqual(text);
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'b')).toEqual(text);
});

test('each daemon keeps its own plugin: an ask never reaches another daemon, and a gone frame drops what waits', async () => {
  const s = rig(() => undefined);
  expect(await s.bus.postProcess('other', 'notes', 'tidy', 'raw')).toBeUndefined();
  expect(s.posted).toEqual([]);
  const waiting = s.bus.postProcess('d', 'notes', 'tidy', 'raw', 5_000);
  s.detach();
  expect(await waiting).toBeUndefined();
  expect(s.bus.available('d', 'notes')).toBe(false);
  // A stale detach does not remove a newer host.
  const first = { post: () => undefined };
  const stale = s.bus.attach('d', 'n2', first);
  s.bus.attach('d', 'n2', { post: () => undefined });
  stale();
  expect(s.bus.available('d', 'n2')).toBe(true);
});

test('a menu choice is told to the plugin once and never waited for', () => {
  const s = rig(() => undefined);
  s.bus.select('d', 'notes', 'open-it', 'subject-1');
  s.bus.select('d', 'notes', 'open-it');
  s.bus.select('other', 'notes', 'open-it');
  expect(s.posted).toEqual([
    { id: 0, hook: 'menu-select', decl: 'open-it', subject: 'subject-1' },
    { id: 1, hook: 'menu-select', decl: 'open-it' },
  ]);
  const throwing = new HookBus();
  throwing.attach('d', 'notes', {
    post: () => {
      throw new Error('gone');
    },
  });
  throwing.select('d', 'notes', 'x');
});

test('no more than the pending cap is ever waiting on plugins at once', async () => {
  const s = rig(() => undefined);
  const asks = Array.from({ length: 70 }, () => s.bus.postProcess('d', 'notes', 'tidy', 'raw', 20));
  expect((await Promise.all(asks)).every(spans => spans === undefined)).toBe(true);
  expect(s.posted.length).toBe(64);
});
