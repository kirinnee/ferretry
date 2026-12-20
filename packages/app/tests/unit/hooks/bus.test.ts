import { expect, test } from 'bun:test';
import {
  BREAKER_FAILS,
  BREAKER_PAUSE_MS,
  type HookAttachment,
  HookBus,
  type HookRequest,
} from '../../../src/hooks/bus.ts';

const text = [{ kind: 'text' as const, text: 'tidy' }];

function rig(reply: (request: HookRequest, mine: HookAttachment) => void) {
  let clock = 0;
  const bus = new HookBus(() => clock);
  const posted: HookRequest[] = [];
  const holder: { mine?: HookAttachment } = {};
  const mine = bus.attach('d', 'notes', {
    post: request => {
      posted.push(request);
      reply(request, holder.mine as HookAttachment);
    },
  });
  holder.mine = mine;
  return { bus, posted, mine, detach: mine.detach, tick: (ms: number) => (clock += ms) };
}

test('a post-processor answers with display spans, checked before they are drawn', async () => {
  const s = rig((request, mine) => mine.answer(request.id, text));
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'raw')).toEqual(text);
  expect(s.posted).toEqual([{ id: 0, hook: 'post-process', decl: 'tidy', text: 'raw' }]);
});

test('a plugin that never answers is dropped at the limit, and a late answer is ignored', async () => {
  const s = rig(() => undefined);
  expect(await s.bus.postProcess('d', 'notes', 'tidy', 'raw', 5)).toBeUndefined();
  s.mine.answer(0, text);
  s.mine.answer(99, text);
});

test('a malformed answer or a throwing host is dropped the same way', async () => {
  const bad = rig((request, mine) => mine.answer(request.id, [{ kind: 'link', text: 'x', href: 'javascript:1' }]));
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
  const s = rig((request, mine) => (answer ? mine.answer(request.id, text) : undefined));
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
  stale.detach();
  expect(s.bus.available('d', 'n2')).toBe(true);
});

test('only the frame instance a request was sent through can answer it', async () => {
  const bus = new HookBus();
  const sent: { by: string; id: number }[] = [];
  const mine = bus.attach('d', 'notes', { post: request => sent.push({ by: 'notes', id: request.id }) });
  // Another plugin on the same daemon, and the same plugin on another daemon, each with a frame of their own.
  const other = bus.attach('d', 'other', { post: request => sent.push({ by: 'other', id: request.id }) });
  const elsewhere = bus.attach('e', 'notes', { post: request => sent.push({ by: 'elsewhere', id: request.id }) });
  const asked = bus.postProcess('d', 'notes', 'tidy', 'raw', 40);
  const id = sent[0]?.id ?? -1;
  other.answer(id, text);
  elsewhere.answer(id, text);
  // Neither settled it: the plugin's own late answer is too late, and the original is drawn.
  expect(await asked).toBeUndefined();
  mine.answer(id, text);
  // And the right instance, in time, does.
  const right = bus.postProcess('d', 'notes', 'tidy', 'raw', 500);
  const next = sent.at(-1)?.id ?? -1;
  other.answer(next, text);
  mine.answer(next, text);
  expect(await right).toEqual(text);
});

test('a replaced frame can answer nothing and what waited on it is dropped; detaching cancels at once', async () => {
  const bus = new HookBus();
  const old = bus.attach('d', 'notes', { post: () => undefined });
  const waiting = bus.postProcess('d', 'notes', 'tidy', 'raw', 5_000);
  const replacement = bus.attach('d', 'notes', { post: () => undefined });
  expect(await waiting).toBeUndefined();
  const again = bus.postProcess('d', 'notes', 'tidy', 'raw', 40);
  old.answer(1, text);
  old.answer(0, text);
  expect(await again).toBeUndefined();
  const cancelled = bus.postProcess('d', 'notes', 'tidy', 'raw', 5_000);
  replacement.detach();
  expect(await cancelled).toBeUndefined();
  expect(bus.available('d', 'notes')).toBe(false);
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
