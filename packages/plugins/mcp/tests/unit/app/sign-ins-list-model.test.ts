import { describe, expect, it } from 'bun:test';
import { clockTime, originLabel, renewsIn, signInRow, signInRows } from '../../../app/lib/sign-ins-list-model.ts';
import { mcpProjectSubject } from '../../../contract/index.ts';
import { mcpConnection, NOW } from './mcp-fixtures.ts';

const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

describe('how a sign-in names where it comes from', () => {
  it('says global, personal, or the repo by name', () => {
    expect(originLabel({ kind: 'global' })).toBe('global');
    expect(originLabel({ kind: 'personal' })).toBe('personal');
    expect(originLabel({ kind: 'repo', name: 'infra' })).toBe('repo: infra');
    expect(originLabel({ kind: 'repo' })).toBe('repo');
  });
});

describe('how long until, and what time', () => {
  it('counts in minutes, hours and days, and says now once it has passed', () => {
    expect(renewsIn(at(41), NOW)).toBe('41 min');
    expect(renewsIn(at(3 * 60), NOW)).toBe('3 h');
    expect(renewsIn(at(2 * 24 * 60), NOW)).toBe('2 d');
    expect(renewsIn(at(-5), NOW)).toBe('now');
    expect(renewsIn('not a time', NOW)).toBe('now');
  });

  it('shows a time on the person’s own clock, with the day once it is not today', () => {
    const sameDay = new Date(NOW + 60_000).toISOString();
    expect(clockTime(sameDay, NOW)).toBe(
      new Date(sameDay).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    );
    const later = at(3 * 24 * 60);
    expect(clockTime(later, NOW)).toContain(', ');
    expect(clockTime(later, NOW)).toContain(
      new Date(later).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
    );
  });
});

describe('one sign-in as a row', () => {
  it('reads a renewing sign-in as signed in, with when it renews', () => {
    expect(signInRow(mcpConnection({ expiresAt: at(41) }), NOW)).toMatchObject({
      kind: 'mcp',
      id: 'linear',
      name: 'linear',
      origin: 'global',
      status: 'Signed in',
      detail: 'renews in 41 min',
      tone: 'ok',
      refresh: { can: true },
      signIn: 'Sign in again',
    });
    const bare = signInRow(mcpConnection({ expiresAt: undefined }), NOW);
    expect(bare.status).toBe('Signed in');
    expect(bare).not.toHaveProperty('detail');
  });

  it('reads one that cannot renew as expiring at a time, and offers no Refresh, saying why', () => {
    const row = signInRow(mcpConnection({ renewable: false, expiresAt: at(30) }), NOW);
    expect(row).toMatchObject({ status: 'Signed in', detail: `expires ${clockTime(at(30), NOW)}` });
    expect(row.tone).toBe('ok');
    expect(row.refresh).toEqual({
      can: false,
      reason: 'This server gave no way to renew, so only signing in again helps.',
    });
  });

  it('reads an expired sign-in as renewing at the next launch, or as expired when it cannot', () => {
    expect(signInRow(mcpConnection({ state: 'expired' }), NOW)).toMatchObject({
      status: 'Expired',
      detail: 'renews at next launch',
      tone: 'pend',
      refresh: { can: true },
    });
    expect(signInRow(mcpConnection({ state: 'expired', renewable: false, expiresAt: at(-30) }), NOW)).toMatchObject({
      status: 'Expired',
      detail: clockTime(at(-30), NOW),
      tone: 'warn',
    });
    const bare = signInRow(mcpConnection({ state: 'expired', renewable: false, expiresAt: undefined }), NOW);
    expect(bare.status).toBe('Expired');
    expect(bare).not.toHaveProperty('detail');
  });

  it('reads a server nobody signed in to as needing one, with a plain Sign in and no Refresh', () => {
    expect(
      signInRow(
        mcpConnection({ state: 'needs-sign-in', renewable: false, signedInAt: undefined, expiresAt: undefined }),
        NOW,
      ),
    ).toEqual({
      kind: 'mcp',
      id: 'linear',
      name: 'linear',
      origin: 'global',
      status: 'Needs sign-in',
      tone: 'warn',
      refresh: { can: false, reason: 'Sign in first: there is nothing to renew.' },
      signIn: 'Sign in',
    });
  });

  it('says a renewal failed, and why, ahead of anything else it knows', () => {
    expect(
      signInRow(mcpConnection({ state: 'needs-sign-in', renewable: false, lastRenewError: 'refused' }), NOW),
    ).toMatchObject({ status: 'Renew failed', detail: 'refused', tone: 'warn', signIn: 'Sign in again' });
    expect(signInRow(mcpConnection({ lastRenewError: 'no answer' }), NOW)).toMatchObject({
      status: 'Renew failed',
      detail: 'no answer',
      refresh: { can: true },
    });
  });

  it('names a project server by its own name and its repo', () => {
    const row = signInRow(
      mcpConnection({
        component: mcpProjectSubject('grafana', 'a1b2c3d4e5f6'),
        origin: { kind: 'repo', name: 'infra' },
      }),
      NOW,
    );
    expect(row).toMatchObject({ id: 'grafana..a1b2c3d4e5f6', name: 'grafana', origin: 'repo: infra' });
  });
});

describe('the whole list', () => {
  it('puts the rows that need a person first, then goes by name', () => {
    const rows = signInRows(
      [
        mcpConnection({ component: 'mobbin' }),
        mcpConnection({ component: 'argo', state: 'needs-sign-in', renewable: false }),
        mcpConnection({ component: 'Github', lastRenewError: 'refused' }),
        mcpConnection({ component: 'aws' }),
      ],
      NOW,
    );
    expect(rows.map(row => row.name)).toEqual(['argo', 'Github', 'aws', 'mobbin']);
  });
});
