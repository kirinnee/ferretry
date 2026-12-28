import { describe, expect, test } from 'bun:test';
import {
  OLDER_HOME_REMEDY,
  OLDER_HOME_REMEDY_BY_INSTALLER,
  closeAck,
  decideHome,
  insideFence,
  isOtherHome,
  type MintedIds,
  type OpaqueId,
} from '../../contract/index.ts';

const minted = (ids: readonly string[]): MintedIds => {
  const set = new Set(ids);
  return { has: id => typeof id === 'string' && set.has(id), get: id => String(id) as OpaqueId };
};

describe('closeAck (§4.7 runtime layer)', () => {
  test('a write-only result keeps only status, code and minted ids', () => {
    const raw = { status: 'done', url: 'https://example.test/#c2VjcmV0', title: 'secret' };
    expect(closeAck(raw, minted([]))).toEqual({ status: 'done' });
  });
  test('an id the kernel did not mint is refused', () => {
    expect(closeAck({ status: 'done', ids: ['https://example.test/'] }, minted([]))).toEqual({
      status: 'refused',
      code: 'unminted_id',
    });
  });
  test('a minted id is kept', () => {
    expect(closeAck({ status: 'done', ids: ['p1'] }, minted(['p1']))).toEqual({
      status: 'done',
      ids: ['p1' as OpaqueId],
    });
  });
  test('a getter, a class instance or an unknown status is malformed', () => {
    const getter = Object.defineProperty({}, 'status', { get: () => 'done', enumerable: true });
    class Result {
      status = 'done';
    }
    for (const raw of [getter, new Result(), { status: 'ok' }, { status: 'done', code: 'nope' }, null, 'done'])
      expect(closeAck(raw, minted([]))).toEqual({ status: 'refused', code: 'malformed_result' });
  });
  test('the answer is frozen', () => {
    expect(Object.isFrozen(closeAck({ status: 'done' }, minted([])))).toBe(true);
  });
});

describe('decideHome (§9.3)', () => {
  test('nothing or an empty folder is created', () => {
    expect(decideHome('/h', { kind: 'missing' }).kind).toBe('create');
    expect(decideHome('/h', { kind: 'empty' }).kind).toBe('create');
  });
  test('a format-1 home.json starts', () => {
    const text = JSON.stringify({ format: 1, createdBy: 'fyd 5.0.0', createdAt: '2026-11-06T09:00:00Z' });
    expect(decideHome('/h', { kind: 'home-json', text }).kind).toBe('start');
  });
  test('a non-empty folder with no home.json is refused, saying Ferretry 5 starts empty', () => {
    const decision = decideHome('/h', { kind: 'no-home-json' });
    expect(decision.kind).toBe('refuse');
    expect(decision.kind === 'refuse' && decision.sentence).toContain(OLDER_HOME_REMEDY);
    expect(decision.kind === 'refuse' && decision.sentence).toContain('will not use or change it');
  });
  test('the install line and Homebrew say the same words as fy and fyd except the last step (fy is still 4 when they refuse)', () => {
    const shared = OLDER_HOME_REMEDY.slice(0, OLDER_HOME_REMEDY.indexOf('then `fy daemon install`'));
    expect(OLDER_HOME_REMEDY_BY_INSTALLER.installLine.startsWith(shared)).toBe(true);
    expect(OLDER_HOME_REMEDY_BY_INSTALLER.homebrew.startsWith(shared)).toBe(true);
    expect(OLDER_HOME_REMEDY_BY_INSTALLER.installLine).toContain(
      'then run this install line again, and Ferretry starts empty.',
    );
    expect(OLDER_HOME_REMEDY_BY_INSTALLER.homebrew).toContain(
      'then run this Homebrew command again, then `fy daemon install`, and Ferretry starts empty.',
    );
    // The first step needs `fy`, and a person who removed Ferretry 4 to install 5 has none: seen on a Mac, 2026-12-24.
    expect(OLDER_HOME_REMEDY_BY_INSTALLER.homebrew).toContain(
      '`brew install --cask kirinnee/ferretry/ferretry@4` brings it back',
    );
  });
  test('a lower, higher or unreadable home.json is refused', () => {
    const at = '2026-11-06T09:00:00Z';
    for (const text of [
      JSON.stringify({ format: 0, createdBy: 'x', createdAt: at }),
      JSON.stringify({ format: 2 }),
      '{',
    ])
      expect(decideHome('/h', { kind: 'home-json', text }).kind).toBe('refuse');
  });
});

describe('insideFence (§7.7)', () => {
  test('the home, moved-aside homes and moved-aside plugin folders are fenced', () => {
    expect(insideFence('/u/.ferretry', '/u/.ferretry')).toBe(true);
    expect(insideFence('/u/.ferretry', '/u/.ferretry/state/vault/vault.json')).toBe(true);
    expect(insideFence('/u/.ferretry', '/u/.ferretry-before-2026-11-06-0900/state')).toBe(true);
  });
  test('every folder an update or a way back leaves beside the home is fenced, by the name of THIS home', () => {
    for (const home of ['/u/.ferretry', '/srv/one/data'])
      for (const behind of [
        '-before-20260102-030405',
        '-before-20260102-030405.part',
        '-newer-20260102-030405',
        '-back-20260102-030405',
      ]) {
        expect(insideFence(home, `${home}${behind}`)).toBe(true);
        expect(insideFence(home, `${home}${behind}/state/vault/vault.json`)).toBe(true);
        expect(
          isOtherHome(home.slice(home.lastIndexOf('/') + 1), `${home.slice(home.lastIndexOf('/') + 1)}${behind}`),
        ).toBe(true);
      }
    // A name that is only half there is refused; it is not taken for a whole home, whose rights the start would set.
    expect(insideFence('/u/.ferretry', '/u/.ferretry-newer-2026')).toBe(true);
    expect(isOtherHome('.ferretry', '.ferretry-newer-2026')).toBe(false);
    // The home of another daemon beside this one is that daemon's own to guard.
    expect(insideFence('/u/.ferretry', '/u/.other-newer-20260102-030405')).toBe(false);
  });
  test('the worktrees folder and the owner work are not', () => {
    expect(insideFence('/u/.ferretry', '/u/.ferretry-worktrees/x')).toBe(false);
    expect(insideFence('/u/.ferretry', '/u/work/repo')).toBe(false);
    for (const own of ['notes', 'newer-ideas', 'back-office', 'backup', 'newer'])
      expect(insideFence('/u/ferretry', `/u/ferretry-${own}/x`)).toBe(false);
  });
});
