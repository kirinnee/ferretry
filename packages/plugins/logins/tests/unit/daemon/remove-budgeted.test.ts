/**
 * Removing a login whose file carries a `budget` end to end through the host's real config port. That limit is measured by nobody (Usage reads
 * config/usage.yaml only), so taking it out loosens nothing: the login is removed in ONE step for any caller and the judge is never asked.
 */
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { describe, expect, test } from 'bun:test';
import type { ConfigWriteJudgement } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, standInAdmission, testHost } from '@ferretry/kernel/testing';
import { LoginsUsedBy } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { emptyVault } from '../../support/fake-vault.ts';

const runtimes = implementDaemon(
  definePlugin({
    id: 'runtimes',
    title: 'Runtimes',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['runtime'],
    hooks: { takes: [{ hook: LoginsUsedBy, key: 'runtimes' }] },
  }),
  { build: () => ({ hooks: { 'logins.used-by:runtimes': { of: () => [] } } }) as never },
);

const budgeted = { harness: 'claude-code', store: 'host', budget: { daily: { hard: 5 } } };
const plain = { harness: 'claude-code', store: 'host' };

/** The kernel's judge for this call: `verdict` is what Gate answers; every ask is recorded. */
async function world(verdict: 'apply' | 'hold', files: Record<string, unknown>) {
  const asked: ConfigWriteJudgement[] = [];
  const gate = {
    ...standInAdmission(() => owner()),
    judgeConfigWrite: (input: ConfigWriteJudgement) => (asked.push(input), verdict),
  };
  const host = await testHost({
    plugins: [daemon, runtimes],
    fakes: { gate: new FakeGate(), vault: emptyVault() },
    gate,
    config: { logins: files },
  });
  return { host, asked };
}

describe('removing a login whose file carries a limit', () => {
  for (const verdict of ['apply', 'hold'] as const)
    test(`a login whose file carries a limit nothing measures is removed in ONE step whatever the judge would say (${verdict}): applied, gone, the judge never asked`, async () => {
      const { host, asked } = await world(verdict, { work: budgeted });
      try {
        const staged = await host.request('POST', '/v1/logins/changes', { body: { kind: 'login.remove', id: 'work' } });
        expect(staged.status).toBe(200);
        const applied = await host.request('POST', `/v1/logins/changes/${staged.json<{ id: string }>().id}/apply`);
        expect(applied.status).toBe(200);
        expect(applied.json<{ outcome: string }>().outcome).toBe('applied');
        expect(await host.request('GET', '/v1/logins').then(r => r.body)).not.toContain('"work"');
        expect(asked).toEqual([]);
      } finally {
        await host.stop();
      }
    });

  test('an unbudgeted login is removed without the judge being asked, whoever asks', async () => {
    const { host, asked } = await world('hold', { home: plain });
    try {
      const staged = await host.request('POST', '/v1/logins/changes', { body: { kind: 'login.remove', id: 'home' } });
      expect(staged.status).toBe(200);
      const applied = await host.request('POST', `/v1/logins/changes/${staged.json<{ id: string }>().id}/apply`);
      expect(applied.json<{ outcome: string }>().outcome).toBe('applied');
      expect(await host.request('GET', '/v1/logins').then(r => r.body)).not.toContain('"home"');
      expect(asked).toEqual([]);
    } finally {
      await host.stop();
    }
  });
});
