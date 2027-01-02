import { describe, expect, test } from 'bun:test';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { LoginStanding } from '../../../daemon/lib/service/login-standing.ts';

const id = (name: string) => name as LoginView['id'];

function world() {
  const rows = new Map<string, LoginView>([
    ['one', sampleLogin('one')],
    ['two', sampleLogin('two')],
  ]);
  const state = { broken: false };
  const standing = new LoginStanding(async login => {
    if (state.broken) throw new Error('not readable');
    return rows.get(login);
  });
  const shows = (name: string, shown: Partial<LoginView>) =>
    rows.set(name, { ...(rows.get(name) as LoginView), ...shown });
  const moved = (name: string, change = 'status') => standing.moved({ loginId: id(name), change });
  return { rows, state, shows, moved };
}

describe('whether news about a login may change the fleet', () => {
  test('a number, its age, the sentence about the check and the next renewal do not', async () => {
    const w = world();
    await w.moved('one');
    const { status } = w.rows.get('one') as LoginView;

    w.shows('one', {
      usage: { fiveHour: { usedPercent: 42 }, weekly: { usedPercent: 7 } },
      checkNow: { available: false, reason: 'checking' },
      renewal: { nextAt: '2026-11-08T17:00:00.000Z' as never },
      status: { ...status, explanation: 'Checked just now.', lastCheckedAt: '2026-11-08T09:00:00.000Z' as never },
    });

    expect(await w.moved('one')).toBe(false);
  });

  test('a sign-out, a switch, another plan and another runtime on it do, each once', async () => {
    const w = world();
    await w.moved('one');
    const { status } = w.rows.get('one') as LoginView;
    for (const shown of [
      { status: { ...status, word: 'needs_sign_in' } },
      { status: { ...status, planType: 'max' } },
      { usedBy: ['mine'] },
      { signInCounter: 2 },
    ] satisfies Partial<LoginView>[]) {
      w.shows('one', shown);
      expect([await w.moved('one'), await w.moved('one')]).toEqual([true, false]);
    }
  });

  test('the first news of each login does, and news of one login says nothing of another', async () => {
    const w = world();
    expect(await w.moved('one')).toBe(true);
    w.shows('two', { usedBy: ['mine'] });
    expect(await w.moved('one')).toBe(false);
    expect([await w.moved('two'), await w.moved('two')]).toEqual([true, false]);
  });

  test('every word but status does, also for a login that is gone', async () => {
    const w = world();
    await w.moved('one');
    for (const change of ['added', 'edited', 'signed-out', 'enabled', 'disabled'])
      expect(await w.moved('one', change)).toBe(true);
    w.rows.delete('one');
    expect(await w.moved('one', 'removed')).toBe(true);
  });

  test('a login that cannot be read counts as moved, and the next readable one too', async () => {
    const w = world();
    await w.moved('one');
    w.state.broken = true;
    expect([await w.moved('one'), await w.moved('one')]).toEqual([true, true]);
    w.state.broken = false;
    expect([await w.moved('one'), await w.moved('one')]).toEqual([true, false]);
  });
});
