/**
 * THE PAGE'S SAVE OVER THE HOST'S REAL CONFIG PORT (its held-edit rules, a judge that holds a loosening), not a stand-in: a change
 * that waits for the owner in `git-accounts.yaml`, then the person presses ANOTHER row. The press must be in effect at once, and the
 * waiting change must still wait, out of effect.
 */
import { expect, it } from 'bun:test';
import type { ConfigPort, ConfigWriteJudgement } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { owner, standInAdmission, testHost } from '@ferretry/kernel/testing';
import { GitAccountsConfigDef } from '../../contract/index.ts';
import { ghActsSave, readGhActs } from '../../daemon/lib/gh-acts-page.ts';

async function world() {
  const verdict = { now: 'hold' as 'apply' | 'hold' };
  let config: ConfigPort | undefined;
  const probe = implementDaemon(
    definePlugin({
      id: 'git-accounts',
      title: 'Git accounts',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      data: { config: [GitAccountsConfigDef] },
    }),
    {
      build: ctx => {
        config = ctx.kernel.config;
        return {};
      },
    },
  );
  const host = await testHost({
    plugins: [probe],
    gate: { ...standInAdmission(() => owner()), judgeConfigWrite: (_input: ConfigWriteJudgement) => verdict.now },
    config: { 'git-accounts.yaml': { acts: { label: 'off' } } },
  });
  if (config === undefined) throw new Error('the probe was not built');
  return { host, config, verdict };
}

it('a press of one row beside a waiting change of another is in effect, and the waiting change stays out of effect', async () => {
  const { host, config, verdict } = await world();
  try {
    // Somebody else's change: Labels Off to On, held for the owner.
    const waiting = await config.write(GitAccountsConfigDef, undefined, { patch: { acts: { label: 'on' } } });
    expect(waiting.kind).toBe('held');

    verdict.now = 'apply';
    const before = await readGhActs(config);
    expect(before.rows.label).toBe('off');
    expect(before.waiting).toHaveLength(1);

    const answer = await ghActsSave(config)({
      row: 'release',
      setting: 'off',
      etag: before.etag,
      from: before.rows.release,
    });
    expect(answer.rows.release).toBe('off');
    // Labels is still Off (the waiting On is not in effect) and still waits, named.
    expect(answer.rows.label).toBe('off');
    expect(answer.waiting.join(' ')).toContain('Labels');
    expect(config.fileState(GitAccountsConfigDef).state).toBe('held');
  } finally {
    await host.stop();
  }
});

it('a press of a row that was Off goes back to its start word without dropping the rows beside it (within acts)', async () => {
  const { host, config, verdict } = await world();
  try {
    verdict.now = 'apply';
    const before = await readGhActs(config);
    await ghActsSave(config)({ row: 'work', setting: 'off', etag: before.etag, from: before.rows.work });
    const next = await readGhActs(config);
    const answer = await ghActsSave(config)({ row: 'draft', setting: 'off', etag: next.etag, from: next.rows.draft });
    expect(answer.rows).toMatchObject({ work: 'off', draft: 'off', label: 'off', release: 'ask' });
  } finally {
    await host.stop();
  }
});
