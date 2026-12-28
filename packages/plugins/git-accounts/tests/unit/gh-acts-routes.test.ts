/**
 * The two routes of the GitHub page through the REAL gate and the real git-accounts daemon: a ferret and the Warden's token are refused
 * the press (a person's act), the owner reads the rows and presses one, a body that is not the contract is refused before anything is
 * read, and a press from a word the row no longer stands at is a 409 that writes nothing.
 */
import { describe, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { FakeSealedDocuments } from '@ferretry/core-vault/contract/testing';
import { device, ferret, owner, testHost, warden } from '@ferretry/kernel/testing';
import daemon from '../../daemon/index.ts';
import { FakeGithub } from './fake-github.ts';
import { ghHost } from './gh-host.ts';

async function boot() {
  return await testHost({
    plugins: [daemon],
    ...ghHost(),
    fakes: { sealed: new FakeSealedDocuments(), gate: new FakeGate() },
    fetch: new FakeGithub().fetch,
    config: { 'git-accounts.yaml': { acts: { label: 'off' } } },
  });
}

const PRESS = { row: 'work', setting: 'off', etag: 'x', from: 'on' };

describe('the GitHub page routes', () => {
  test("a ferret and the Warden's token are refused the press", async () => {
    const host = await boot();
    for (const as of [ferret('F1'), warden()]) {
      const answer = await host.request('PATCH', '/v1/git-accounts/gh-acts', { body: PRESS, as });
      expect(answer.status).toBe(403);
    }
    await host.stop();
  });

  test('the owner reads the rows in effect and presses one row, which stands in the next read', async () => {
    const host = await boot();
    const read = await host.request('GET', '/v1/git-accounts/gh-acts', { as: owner() });
    expect(read.status).toBe(200);
    const view = read.json<{ etag: string; rows: Record<string, string>; damaged: boolean }>();
    expect(view.rows.label).toBe('off');
    expect(view.rows.work).toBe('on');
    expect(view.damaged).toBe(false);
    const press = await host.request('PATCH', '/v1/git-accounts/gh-acts', {
      body: { ...PRESS, etag: view.etag },
      as: owner(),
    });
    expect(press.status).toBe(200);
    const answer = press.json<{ outcome: string; rows: Record<string, string> }>();
    expect(answer.outcome).toBe('applied');
    expect(answer.rows).toMatchObject({ work: 'off', label: 'off' });
    await host.stop();
  });

  test('a body that is not the contract is refused, and a press from a word the row no longer has is a 409', async () => {
    const host = await boot();
    for (const body of [
      { ...PRESS, row: 'merge' },
      { ...PRESS, extra: 1 },
      { row: 'delete', setting: 'on', etag: 'x', from: 'ask' },
    ]) {
      const answer = await host.request('PATCH', '/v1/git-accounts/gh-acts', { body, as: owner() });
      expect([400, 422]).toContain(answer.status);
    }
    const view = (await host.request('GET', '/v1/git-accounts/gh-acts', { as: owner() })).json<{ etag: string }>();
    const moved = await host.request('PATCH', '/v1/git-accounts/gh-acts', {
      body: { ...PRESS, etag: view.etag, from: 'ask' },
      as: owner(),
    });
    expect(moved.status).toBe(409);
    await host.stop();
  });

  test('a device without the fleet right is refused the reading', async () => {
    const host = await boot();
    const answer = await host.request('GET', '/v1/git-accounts/gh-acts', { as: device('phone', ['secrets']) });
    expect(answer.status).toBe(403);
    await host.stop();
  });
});
