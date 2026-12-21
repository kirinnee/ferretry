import { expect, test } from 'bun:test';
import { testHost } from '@ferretry/kernel/testing';
import { GatePort, OwnerRevealLedgerFile } from '../../contract/index.ts';
import gate from '../../daemon/index.ts';

test('the real Gate audits names only and publishes a names-only other-device notification event', async () => {
  const host = await testHost({ plugins: [gate] });
  try {
    const values = host.provided(GatePort).ownerValues;
    if (values === undefined) throw new Error('owner value port missing');
    const target = { kind: 'account' as const, account: 'WORK', field: 'password' };
    await values.record('phone', target, 'succeeded');
    await values.record('phone', target, 'refused');
    const records = (host.state('gate').files.get('audit.jsonl') ?? '')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      event: 'secrets.revealed',
      actor: { kind: 'device', deviceId: 'phone' },
      subject: 'WORK',
      outcome: 'succeeded',
      detail: { act: 'reveal-value', kind: 'account', account: 'WORK', field: 'password' },
    });
    expect(records[1].outcome).toBe('refused');
    expect(records.flatMap(record => Object.keys(record.detail))).not.toContain('value');
    expect(JSON.stringify(records)).not.toMatch(/prefix|length|hash/u);
    expect(host.published.filter(event => event.event === 'gate.owner-value-disclosed')).toEqual([
      { event: 'gate.owner-value-disclosed', payload: { device: 'phone', target } },
    ]);
  } finally {
    await host.stop();
  }
});

test('the real Gate audits a scoped secret reveal by its full name and scope', async () => {
  const host = await testHost({ plugins: [gate] });
  try {
    const values = host.provided(GatePort).ownerValues;
    if (values === undefined) throw new Error('owner value port missing');
    const target = {
      kind: 'secret' as const,
      name: 'DEPLOY_TOKEN',
      scope: 'project' as const,
      scopeId: 'docs-project',
    };
    await values.record('phone', target, 'succeeded');
    const records = (host.state('gate').files.get('audit.jsonl') ?? '')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      event: 'secrets.revealed',
      actor: { kind: 'device', deviceId: 'phone' },
      subject: 'DEPLOY_TOKEN',
      outcome: 'succeeded',
      detail: { act: 'reveal-value', ...target },
    });
    expect(Object.keys(records[0].detail).sort()).toEqual(['act', 'kind', 'name', 'scope', 'scopeId']);
  } finally {
    await host.stop();
  }
});

test('the real Gate shares reveal limits across devices and restores them after a daemon restart', async () => {
  const host = await testHost({ plugins: [gate] });
  let restarted: Awaited<ReturnType<typeof testHost>> | undefined;
  try {
    const values = host.provided(GatePort).ownerValues;
    if (values === undefined) throw new Error('owner value port missing');
    const target = { kind: 'secret' as const, name: 'TOKEN', scope: 'machine' as const };
    for (let i = 0; i < 10; i++) {
      const device = `phone-${i}`;
      await values.consume(values.stage(device, target), device);
    }
    expect(host.state('gate').files.get(OwnerRevealLedgerFile.path)).toContain('phone-0');
    restarted = await host.restart();
    const restored = restarted.provided(GatePort).ownerValues;
    if (restored === undefined) throw new Error('restored owner value port missing');
    await expect(restored.consume(restored.stage('tablet', target), 'tablet')).rejects.toThrow('Ten reveal attempts');
  } finally {
    await restarted?.stop();
    await host.stop();
  }
});

test('the real export stage digest is kept out of audit and notifications; records contain selected names and flags only', async () => {
  const host = await testHost({ plugins: [gate] });
  try {
    const values = host.provided(GatePort).ownerValues;
    if (values === undefined) throw new Error('owner value port missing');
    const target = { kind: 'export' as const, accounts: ['OTHER', 'WORK'], seeds: true, recoveryCodes: false };
    const subject = values.stage('phone', target);
    expect(subject).toMatch(/^ax_[0-9a-f]{64}_[0-9a-f]{24}$/u);
    await values.record('phone', target, 'succeeded');
    const log = host.state('gate').files.get('audit.jsonl') ?? '';
    const records = log
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(records.map(record => record.subject)).toEqual(['OTHER', 'WORK']);
    expect(records.map(record => record.detail)).toEqual([
      { act: 'export-accounts', seeds: true, recoveryCodes: false },
      { act: 'export-accounts', seeds: true, recoveryCodes: false },
    ]);
    expect(log).not.toContain(subject);
    expect(log).not.toMatch(/digest|prefix|length|hash/u);
    expect(host.published.filter(event => event.event === 'gate.owner-value-disclosed')).toEqual([
      { event: 'gate.owner-value-disclosed', payload: { device: 'phone', target } },
    ]);
  } finally {
    await host.stop();
  }
});
