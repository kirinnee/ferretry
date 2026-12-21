import { expect, it } from 'bun:test';
import type { CiRunsRead, CiRunsTarget } from '@ferretry/plugin-pulls/contract';
import { WardenCiWaits, type CiWaitsPorts } from '../../daemon/lib/ci-waits-service.ts';
import { encodeCiMemory } from '../../daemon/lib/ci-waits.ts';
import { session } from './sweep-harness.ts';
import { at, check, clock } from '../support/ci.ts';
import { NETWORKS, offlineGate } from '../support/offline.ts';

const MIN = 60_000;
function world(kind: 'hung' | 'base' = 'hung') {
  const child = session({ id: 'worker' });
  const fleet = [session({ id: 'lead' }), { ...child, config: { ...child.config, parent: 'lead' } }];
  let stored = encodeCiMemory({
    history: {
      'h|o/r|integration': [1, 2, 3, 4, 5].map(id => ({ id: String(id), run: 10 * MIN, queued: 1000, ended: id })),
    },
    told: [],
  });
  const before = structuredClone(stored);
  const reads: CiRunsTarget[] = [];
  let sends = 0;
  let writes = 0;
  const ports: CiWaitsPorts = {
    config: async () => ({ enabled: true }),
    fresh: async () => fleet,
    pulls: async () =>
      Array.from({ length: kind === 'base' ? 3 : 1 }, (_, index) => ({
        holder: 'worker',
        project: 'p',
        repo: { owner: 'o', name: 'r' },
        number: index + 1,
        url: `https://github.com/o/r/pull/${index + 1}`,
        base: 'main',
      })),
    ciRuns: async (_pull, target): Promise<CiRunsRead> => {
      reads.push(target);
      return {
        kind: 'read',
        sha: 'a'.repeat(40),
        checks:
          kind === 'base'
            ? [check('unit', 'failed')]
            : [check('integration', 'running', { createdAt: at(0), start: at(0), live: true }), clock(25 * MIN)],
      };
    },
    lead: async () => {
      sends++;
      return 'pending';
    },
    memory: {
      read: async () => stored,
      write: async next => {
        writes++;
        stored = next;
      },
    },
    journal: { record: () => undefined },
  };
  return {
    ports,
    before,
    reads,
    stored: () => stored,
    writes: () => writes,
    sends: () => sends,
    look: async () => await new WardenCiWaits(ports).look(),
  };
}
for (const kind of ['hung', 'base'] as const)
  for (const network of NETWORKS)
    it(`CI ${kind} judgement while ${network}`, async () => {
      const w = world(kind);
      Object.assign(w.ports, { offlineNow: offlineGate(network) });
      await w.look();
      expect(w.sends()).toBe(network === 'refused' ? 0 : 1);
      if (network === 'refused') {
        expect(w.reads).toEqual([]);
        expect(w.writes()).toBe(0);
        expect(w.stored()).toEqual(w.before);
      } else expect(w.reads.length).toBeGreaterThan(0);
    });
it('an outage before the next GitHub read leaves all history and judgements alone', async () => {
  const w = world('base');
  let down = false;
  Object.assign(w.ports, { offlineNow: async () => down });
  const read = w.ports.ciRuns;
  w.ports.ciRuns = async (...args) => {
    const answer = await read(...args);
    down = true;
    return answer;
  };
  await w.look();
  expect(w.reads).toHaveLength(1);
  expect(w.sends()).toBe(0);
  expect(w.writes()).toBe(0);
  expect(w.stored()).toEqual(w.before);
});
it('unknown connectivity still reads and judges CI as before', async () => {
  const w = world();
  Object.assign(w.ports, {
    offlineNow: async () => {
      throw Error('unknown');
    },
  });
  await w.look();
  expect(w.sends()).toBe(1);
});

for (const kind of ['hung', 'base'] as const)
  it('r1-4 commits the CI receipt when the teller commits just before an outage: ' + kind, async () => {
    const w = world(kind);
    let down = false;
    let sends = 0;
    Object.assign(w.ports, { offlineNow: async () => down });
    const lead: CiWaitsPorts['lead'] = async () => {
      sends++;
      down = true;
      return 'pending';
    };
    Object.assign(w.ports, { lead });
    await w.look();
    expect(sends).toBe(1);
    expect(w.stored()).not.toEqual(w.before);
    down = false;
    await w.look();
    expect(sends).toBe(1);
  });

for (const kind of ['queued', 'no-lead'] as const)
  it('r1-4 commits a journal-only judgement before holding later work: ' + kind, async () => {
    const w = world();
    let down = false;
    const events: string[] = [];
    Object.assign(w.ports, { offlineNow: async () => down });
    if (kind === 'queued')
      w.ports.ciRuns = async () => ({
        kind: 'read',
        sha: 'a'.repeat(40),
        checks: [check('integration', 'queued', { createdAt: at(0) }), clock(25 * MIN)],
      });
    else w.ports.fresh = async () => [session({ id: 'worker' })];
    w.ports.journal.record = type => {
      events.push(type);
      down = true;
    };
    await w.look();
    expect(events).toEqual([kind === 'queued' ? 'fleet.warden_ci_queued' : 'fleet.warden_ci_no_lead']);
    expect(w.stored()).not.toEqual(w.before);
    down = false;
    await w.look();
    expect(events).toHaveLength(1);
  });
