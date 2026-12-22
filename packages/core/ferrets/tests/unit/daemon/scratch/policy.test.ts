import { expect, test } from 'bun:test';
import { conversationUnit, heldPath, slugOf, unitOf } from '../../../../daemon/lib/scratch/policy.ts';

const BASE = '/tmp/claude-1000';
const UUID = '11111111-2222-3333-4444-555555555555';

test('Claude spells a working folder with a dash for every character that is not a letter or a digit', () => {
  expect(slugOf('/home/kirin/Workspace/personal/ferretry')).toBe('-home-kirin-Workspace-personal-ferretry');
  expect(slugOf('/a.b_c d')).toBe('-a-b-c-d');
  expect(slugOf(`/${'x'.repeat(250)}`)).toBeUndefined();
});

test('a conversation unit needs both a spellable folder and a conversation id in the shape Claude writes', () => {
  expect(conversationUnit(BASE, '/work/proj', UUID)).toEqual({
    kind: 'conversation',
    path: `${BASE}/-work-proj/${UUID}`,
    slug: '-work-proj',
    name: UUID,
  });
  expect(conversationUnit(BASE, '/work/proj', 'not-a-uuid')).toBeUndefined();
  expect(conversationUnit(BASE, `/${'x'.repeat(250)}`, UUID)).toBeUndefined();
  expect(conversationUnit(BASE, '/work/proj', 'ABCDEF12-2222-3333-4444-555555555555')).toBeUndefined();
});

test('a path is a unit only in exactly the two shapes', () => {
  expect(unitOf(BASE, `${BASE}/-work-proj/${UUID}`)).toMatchObject({
    kind: 'conversation',
    slug: '-work-proj',
    name: UUID,
  });
  expect(unitOf(BASE, `${BASE}/s/123456789012`)).toEqual({
    kind: 'session',
    path: `${BASE}/s/123456789012`,
    name: '123456789012',
  });
  for (const wrong of [
    BASE,
    `${BASE}/-work-proj`,
    `${BASE}/s`,
    `${BASE}/s/12345678901`,
    `${BASE}/s/1234567890123`,
    `${BASE}/s/123456789012/scratchpad`,
    `${BASE}/briefs/${UUID}`,
    `${BASE}/work-proj/${UUID}`,
    `${BASE}/-work-proj/${UUID}/x`,
    `${BASE}/-work-proj//${UUID}`,
    `${BASE}/-work-proj/../s/123456789012`,
    `${BASE}/./s/123456789012`,
    `/tmp/claude-1001/s/123456789012`,
    `s/123456789012`,
    `/etc/passwd`,
  ])
    expect(unitOf(BASE, wrong)).toBeUndefined();
});

test('the held name is a hidden sibling that the same owner always gets again', () => {
  const held = heldPath(`${BASE}/s/123456789012`, 'f1', UUID);
  expect(held).toMatch(/^\/tmp\/claude-1000\/s\/\.fy-remove-[0-9a-f]{64}$/u);
  expect(heldPath(`${BASE}/s/123456789012`, 'f1', UUID)).toBe(held);
  expect(heldPath(`${BASE}/s/123456789012`, 'f2', UUID)).not.toBe(held);
});
