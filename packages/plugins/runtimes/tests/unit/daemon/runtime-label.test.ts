/**
 * The name the owner types for a runtime (`label`): written to the runtime's file, shown first, unique ignoring case, kept
 * when the runtime is edited. The file name stays the id, so nothing that refers to a runtime moves.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { cleanupWorlds } from '../support/fleet-world.ts';
import { change, compose, outcome } from './composed-runtimes-support.ts';

afterEach(cleanupWorlds);

const FILES = {
  runtimes: {
    'claude-you': { login: 'claude-you', profile: 'default' },
    'claude-two': { login: 'claude-two', profile: 'default' },
  },
};

const listed = async (host: Awaited<ReturnType<typeof compose>>['host']) =>
  (await host.request('GET', '/v1/runtimes', { query: { names: '1' } })).json<{
    runtimes: { name: string; label?: string }[];
  }>().runtimes;

describe('runtime.label', () => {
  it('writes the label key alone and the list shows it', async () => {
    const { host, file } = await compose(FILES);
    expect(outcome(await change(host, { kind: 'runtime.label', name: 'claude-you', label: '  GLM work  ' }))).toEqual([
      200,
      '',
    ]);
    expect(file('claude-you')).toEqual({ login: 'claude-you', profile: 'default', label: 'GLM work' });
    expect((await listed(host)).find(row => row.name === 'claude-you')?.label).toBe('GLM work');
  });

  it('says a name only to a reader that asks: a page opened before the update refuses a field it does not know', async () => {
    const { host } = await compose({
      runtimes: { 'claude-you': { login: 'claude-you', profile: 'default', label: 'Mine' } },
    });
    const plain = (await host.request('GET', '/v1/runtimes')).json<{ runtimes: object[] }>().runtimes;
    expect(plain.length).toBeGreaterThan(0);
    for (const row of plain) expect(row).not.toHaveProperty('label');
    expect((await listed(host)).find(row => row.name === 'claude-you')?.label).toBe('Mine');
  });

  it('names a runtime Ferretry derived by writing its file', async () => {
    const { host, file } = await compose({ runtimes: {} });
    expect(outcome(await change(host, { kind: 'runtime.label', name: 'claude-you', label: 'Me' }))).toEqual([200, '']);
    expect(file('claude-you')).toMatchObject({ login: 'claude-you', label: 'Me' });
  });

  it('refuses a name another runtime shows, ignoring case, and lets the runtime keep its own', async () => {
    const { host } = await compose({
      runtimes: { ...FILES.runtimes, 'claude-you': { login: 'claude-you', profile: 'default', label: 'GLM work' } },
    });
    const clash = await change(host, { kind: 'runtime.label', name: 'claude-two', label: 'glm WORK' });
    expect(outcome(clash)).toEqual([409, expect.stringContaining('glm WORK is already the name of another runtime.')]);
    expect(outcome(await change(host, { kind: 'runtime.label', name: 'claude-you', label: 'GLM WORK' }))).toEqual([
      200,
      '',
    ]);
  });

  it('refuses a runtime that does not exist, and a label the wire does not take', async () => {
    const { host } = await compose(FILES);
    expect((await change(host, { kind: 'runtime.label', name: 'nowhere', label: 'X' })).status).toBe(409);
    for (const label of ['', '   ', 'a'.repeat(61), 'two\nlines', 'tab\there', 'nul\u0000']) {
      expect((await change(host, { kind: 'runtime.label', name: 'claude-you', label })).status).toBe(400);
    }
    expect(
      outcome(await change(host, { kind: 'runtime.label', name: 'claude-you', label: 'Ünïcode — 日本 ok' })),
    ).toEqual([200, '']);
  });

  it('is kept when the runtime is edited, and runtime.put sets it (checked the same way)', async () => {
    const { host, file } = await compose({
      runtimes: { ...FILES.runtimes, 'claude-you': { login: 'claude-you', profile: 'default', label: 'Mine' } },
    });
    const edit = {
      kind: 'runtime.put',
      name: 'claude-you',
      credential: 'claude-you',
      profile: 'default',
      create: false,
    };
    expect(outcome(await change(host, edit))).toEqual([200, '']);
    expect(file('claude-you')).toMatchObject({ label: 'Mine' });
    expect(outcome(await change(host, { ...edit, label: 'Renamed' }))).toEqual([200, '']);
    expect(file('claude-you')).toMatchObject({ label: 'Renamed' });
    const added = {
      kind: 'runtime.put',
      name: 'third',
      credential: 'claude-two',
      profile: 'default',
      create: true,
      addAnother: true,
    };
    expect((await change(host, { ...added, label: 'renamed' })).status).toBe(409);
    expect(outcome(await change(host, { ...added, label: 'Third one' }))).toEqual([200, '']);
    expect(file('third')).toMatchObject({ label: 'Third one' });
  });

  it('a label is never another runtime’s stored name, and a new stored name is never somebody’s label', async () => {
    const { host } = await compose({
      runtimes: { ...FILES.runtimes, 'claude-you': { login: 'claude-you', profile: 'default', label: 'chores' } },
    });
    expect((await change(host, { kind: 'runtime.label', name: 'claude-you', label: 'claude-two' })).status).toBe(409);
    const add = {
      kind: 'runtime.put',
      name: 'chores',
      credential: 'claude-you',
      profile: 'default',
      create: true,
      addAnother: true,
    };
    expect((await change(host, add)).status).toBe(409);
    expect((await change(host, { kind: 'runtime.rename', name: 'claude-two', to: 'chores' })).status).toBe(409);
    expect(outcome(await change(host, { kind: 'runtime.rename', name: 'claude-you', to: 'chores' }))).toEqual([
      200,
      '',
    ]);
  });
});
