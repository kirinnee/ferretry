import { expect, test } from 'bun:test';
import { clampOverlay, HookDeclsSchema, parseSpans, safeHref } from '../../../src/hooks/decls.ts';

test('a manifest hook report keeps only closed, plain-text declarations', () => {
  const good = {
    contextMenus: [{ id: 'open-it', on: 'terminal', label: 'Open in Notes', order: 2 }],
    postProcessing: [{ id: 'tidy', on: 'ferret-message' }],
    overlays: [{ id: 'cat', corner: 'bottom-right', width: 80, height: 60 }],
  } as const;
  expect(HookDeclsSchema.parse(good)).toEqual(good as never);
  for (const bad of [
    { contextMenus: [{ id: 'x', on: 'nowhere', label: 'A' }] },
    { contextMenus: [{ id: 'x', on: 'task', label: '<b>bold</b>' }] },
    { contextMenus: [{ id: 'x', on: 'task', label: 'tab\there' }] },
    { contextMenus: [{ id: 'X', on: 'task', label: 'Upper id' }] },
    { contextMenus: [{ id: 'x', on: 'task', label: 'A', html: '<i>' }] },
    { postProcessing: [{ id: 'x', on: 'ferret-message', run: 'code' }] },
    { overlays: [{ id: 'x', corner: 'middle', width: 1, height: 1 }] },
    { contextMenus: Array.from({ length: 17 }, (_, index) => ({ id: `m${index}`, on: 'task', label: 'A' })) },
  ])
    expect(HookDeclsSchema.safeParse(bad).success).toBe(false);
});

test('only an absolute https address with no user name or password is a link the app will open', () => {
  expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
  for (const href of [
    'http://example.com',
    'https://real-bank.com@evil.example/login',
    'https://user:pass@example.com',
    'javascript:alert(1)',
    'data:text/html,x',
    '/relative',
    'file:///etc/passwd',
    'not a url',
    `https://e.com/${'a'.repeat(2_000)}`,
  ])
    expect(safeHref(href)).toBeUndefined();
});

test('display spans are bounded, text or safe links, and a link is normalised', () => {
  expect(
    parseSpans([
      { kind: 'text', text: 'see ' },
      { kind: 'link', text: 'docs', href: 'https://example.com' },
    ]),
  ).toEqual([
    { kind: 'text', text: 'see ' },
    { kind: 'link', text: 'docs', href: 'https://example.com/' },
  ]);
  expect(parseSpans([{ kind: 'link', text: 'x', href: 'javascript:1' }])).toBeUndefined();
  expect(parseSpans([{ kind: 'html', text: '<b>' }])).toBeUndefined();
  expect(parseSpans([{ kind: 'text', text: 'a', extra: 1 }])).toBeUndefined();
  expect(parseSpans('text')).toBeUndefined();
  expect(parseSpans(Array.from({ length: 201 }, () => ({ kind: 'text', text: 'a' })))).toBeUndefined();
  expect(parseSpans(Array.from({ length: 6 }, () => ({ kind: 'text', text: 'a'.repeat(4_000) })))).toBeUndefined();
});

test('an overlay is never larger or smaller than the app allows, whatever it asked for', () => {
  const base = { id: 'cat', corner: 'top-left', width: 80, height: 60 } as const;
  expect(clampOverlay(base)).toEqual({ width: 80, height: 60 });
  expect(clampOverlay({ ...base, width: 5_000, height: 5_000 })).toEqual({ width: 480, height: 360 });
  expect(clampOverlay({ ...base, width: 1, height: -3 })).toEqual({ width: 48, height: 32 });
  expect(clampOverlay({ ...base, width: 80.6, height: 60.4 })).toEqual({ width: 81, height: 60 });
});
