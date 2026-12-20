import { expect, test } from 'bun:test';
import { LaunchGate } from '../../daemon/lib/launch-gate.ts';
import { MemoryApprovals, MemoryCopies, fixedNow, hexOf, sha256 } from './support.ts';

async function fixture() {
  const approvals = new MemoryApprovals();
  const copies = new MemoryCopies();
  const build = { id: 'standup', version: '1.0.0', hash: 'a', daemonHash: await hexOf('approved') };
  await copies.writeBuilt('standup', 'a', 'daemon', new TextEncoder().encode('approved'));
  await approvals.set('standup', { ...build, approvedAt: fixedNow() });
  return { approvals, copies, build, gate: new LaunchGate(approvals, copies, sha256, build) };
}

test('a launch reads current durable approval and exact executable bytes on every attempt', async () => {
  const { approvals, copies, build, gate } = await fixture();
  expect(new TextDecoder().decode(await gate.load())).toBe('approved');
  await copies.writeBuilt('standup', 'a', 'daemon', new TextEncoder().encode('changed'));
  await expect(gate.load()).rejects.toThrow('no longer matches');
  copies.daemons.clear();
  await expect(gate.load()).rejects.toThrow('no longer matches');
  await copies.writeBuilt('standup', 'a', 'daemon', new TextEncoder().encode('approved'));
  for (const altered of [{ hash: 'b' }, { version: '2.0.0' }, { daemonHash: 'different' }]) {
    await approvals.set('standup', { ...build, ...altered, approvedAt: fixedNow() });
    expect(await gate.approved()).toBe(false);
    await expect(gate.load()).rejects.toThrow('no longer has durable approval');
  }
  await approvals.delete('standup');
  expect(await gate.approved()).toBe(false);
});

test('a failed replacement keeps the exact previously proven executable eligible', async () => {
  const { approvals, build, gate } = await fixture();
  await approvals.markRunning('standup', build);
  await approvals.set('standup', { version: '2.0.0', hash: 'b', daemonHash: 'new', approvedAt: fixedNow() });
  expect(await gate.approved()).toBe(true);
  expect(new TextDecoder().decode(await gate.load())).toBe('approved');
});

test('a port-owned buffer cannot change the snapshot while its hash is being checked', async () => {
  const { approvals, copies, build } = await fixture();
  const kept = copies.daemons.get('standup/a')!;
  const gate = new LaunchGate(
    approvals,
    copies,
    async bytes => {
      kept.fill(0);
      return await sha256(bytes);
    },
    build,
  );
  expect(new TextDecoder().decode(await gate.load())).toBe('approved');
});
