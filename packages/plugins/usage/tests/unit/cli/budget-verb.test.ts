import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const FILE = 'budgets:\n  a:\n    daily:\n      trigger: 10\n      hard: 20\n# keep me\n';
const VIEW = { timeZone: 'UTC', timeZoneSet: false, level: 'ok', unpriced: 0, measured: true };

function run(args: string[], options: VerbInvocation['options'], put: unknown = { outcome: 'applied', etag: 'e2' }) {
  const out: string[] = [];
  const writes: { text: string; etag: string }[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      if (route === 'GET /v1/logins') return { logins: [{ id: 'a' }] } as never;
      if (route === 'GET /v1/config/file') return { exists: true, text: FILE, etag: 'e1' } as never;
      if (route === 'GET /v1/usage/budgets') return { budgets: [{ login: 'a', budget: VIEW }] } as never;
      writes.push(init?.body as { text: string; etag: string });
      return put as never;
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => out.push(text), isTty: false };
  const verbs = cli.build?.({ manifest, client, io }).verbs;
  return { out, writes, code: () => verbs?.['login budget']?.({ args, options }) };
}

describe('fy login budget', () => {
  test('edits only the levels named, keeps the file’s comments, and says it applied', async () => {
    const t = run(['a'], { 'daily-hard': '30', 'weekly-trigger': '$50' });
    expect(await t.code()).toBe(0);
    expect(t.writes[0]?.text).toContain('hard: 30');
    expect(t.writes[0]?.text).toContain('# keep me');
    expect(t.out.join('')).toBe("a's budget is now daily: trigger $10.00, hard $30.00 · weekly: trigger $50.00.\n");
  });

  test('--clear removes the whole budget, and refuses to be mixed with levels', async () => {
    const cleared = run(['a'], { clear: true });
    expect(await cleared.code()).toBe(0);
    expect(cleared.writes[0]?.text).not.toContain('budgets');
    const mixed = run(['a'], { clear: true, 'daily-hard': '5' });
    expect(await mixed.code()).toBe(1);
    expect(mixed.out.join('')).toContain('--clear removes the whole budget');
  });

  test('says a raise is held for the owner, and a dry run writes nothing', async () => {
    const held = run(
      ['a'],
      { 'daily-hard': '99' },
      { outcome: 'pending', pending: { changes: ['raised'] }, etag: 'e2' },
    );
    await held.code();
    expect(held.out.join('')).toContain('held for the owner (raised)');
    const dry = run(['a'], { 'daily-hard': '25', 'time-zone': 'Asia/Tokyo', 'dry-run': true });
    await dry.code();
    expect(dry.writes).toEqual([]);
    expect(dry.out.join('')).toContain('Would count budgets in Asia/Tokyo.');
  });

  test('a budget and a zone are two writes, the second over the first', async () => {
    const t = run(['a'], { 'daily-hard': '15', 'time-zone': 'Asia/Tokyo' });
    expect(await t.code()).toBe(0);
    expect(t.writes.map(write => write.etag)).toEqual(['e1', 'e2']);
    expect(t.writes[1]?.text).toMatch(/timeZone: Asia\/Tokyo[\s\S]*hard: 15|hard: 15[\s\S]*timeZone: Asia\/Tokyo/u);
    expect(t.out.join('')).toContain('Budgets now count days in Asia/Tokyo.');
    const same = run(['a'], { 'daily-hard': '20' });
    await same.code();
    expect(same.writes).toEqual([]);
    expect(same.out.join('')).toContain("a's budget is already daily: trigger $10.00, hard $20.00");
  });

  test('refuses a bad amount, a bad zone, an unknown login and a wrong argument count, each in one sentence', async () => {
    const bad = run(['a'], { 'daily-hard': 'lots' });
    expect(await bad.code()).toBe(1);
    expect(bad.out.join('')).toContain('--daily-hard takes a dollar amount above 0');
    expect(await run(['a'], { 'time-zone': 'Mars/Base' }).code()).toBe(1);
    const unknown = run(['zzz'], {});
    expect(await unknown.code()).toBe(1);
    expect(unknown.out.join('')).toBe('No login "zzz" on this machine.\n');
    expect(await run([], {}).code()).toBe(2);
  });

  test('with no flags it shows the budget and where the login stands, writing nothing', async () => {
    const t = run(['a'], {});
    expect(await t.code()).toBe(0);
    expect(t.writes).toEqual([]);
    expect(t.out.join('')).toBe('a: daily: trigger $10.00, hard $20.00. What it spent: `fy login check a`.\n');
  });
});
