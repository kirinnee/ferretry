/**
 * WATCHES ON, LOOPS OFF, as every home is by itself: the plugin `loops` alone runs the watches, and the plugin `rounds` (off until its own line)
 * is the only door to loops. Off refuses: no route, no verb, no word, and what a home kept from before starts nothing.
 */
import { describe, expect, test } from 'bun:test';
import { spokenPlugin } from '@ferretry/kernel/contract';
import rounds from '../../../rounds/manifest.ts';
import { LoopsEndpoints } from '../../contract/index.ts';
import loops from '../../manifest.ts';
import { ownerStanding, world } from '../support/world.ts';

const SPEC = {
  probe: { kind: 'command', target: 'tail -n 5 app.log', timeoutSec: 10 },
  everySec: 60,
  window: 'forever',
  rules: [{ kind: 'contains', text: 'ERROR' }],
  wake: 'fy-lead',
  decisionApi: false,
  modelFilter: false,
};
/** What a running round leaves in the file: an active run whose next step would start its builder. */
const RUN =
  "INSERT INTO round_runs (task, project, lead, state, config, started_at) VALUES ('F1', 'unfiled', 'fy-lead', 'active', '{}', 1)";

describe('two switches', () => {
  test('watches are on by themselves; loops start off and need them; a person reads the same two words everywhere', () => {
    expect([loops.startsOff, rounds.startsOff]).toEqual([undefined, true]);
    expect([loops.title, rounds.title]).toEqual(['Watches', 'Loops']);
    expect([spokenPlugin(loops.id), spokenPlugin(rounds.id), spokenPlugin('voice')]).toEqual([
      loops.title,
      rounds.title,
      'voice',
    ]);
    expect(Object.values(rounds.needs).map(token => token.name)).toEqual(
      Object.values(loops.provides).map(token => token.name),
    );
  });

  test('every loop and round route, verb and panel is the plugin `rounds`’, every watch one the plugin `loops`’', () => {
    const paths = (manifest: typeof loops | typeof rounds) =>
      (manifest.actions?.routes ?? []).map(({ key }) => String(key));
    expect(paths(loops).every(path => path.includes(' /v1/watches/'))).toBe(true);
    expect(paths(rounds).sort()).toEqual(Object.values(LoopsEndpoints).map(({ key }) => String(key)).sort());
    expect((loops.actions?.cli ?? []).every(({ verb }) => verb.startsWith('watch '))).toBe(true);
    expect((rounds.actions?.cli ?? []).every(({ verb }) => /^(?:loop|round) /u.test(verb))).toBe(true);
  });
});

describe('loops off', () => {
  test('no loop route answers, and none of their hooks is filled: the Board reads that loops are off', async () => {
    const w = await world({}, {}, false);
    for (const { key } of rounds.actions?.routes ?? []) {
      const [method = '', path = ''] = String(key).split(' ');
      const answer = await w.call(method, path.replace(/:[A-Za-z]+/gu, 'F1'), method === 'GET' ? undefined : {});
      expect([path, answer.status]).toEqual([path, 404]);
    }
    for (const hook of ['board.round-roles', 'board.work-dispatch', 'board.loop-now'])
      expect([hook, w.contribution(hook)]).toEqual([hook, []]);
    expect(w.contribution('board.course')).toHaveLength(1);
    await w.host.stop();
  });

  test('a run and a loop from before start nothing, and every row stays as it was', async () => {
    const w = await world({}, {}, false);
    w.db.exec(RUN);
    const rows = () => [w.db.rows('SELECT * FROM round_runs'), w.db.rows('SELECT * FROM loops')];
    const before = rows();
    const jobs = w.host.jobIds();
    for (const job of jobs) await w.host.runJob(job);
    expect(rows()).toEqual(before);
    expect(jobs.filter(id => /round|now|runs/u.test(id))).toEqual([]);
    expect(jobs.some(id => id.includes('watch'))).toBe(true);
    await w.host.stop();
  });

  test('a watch works, and one a ferret starts waits for the owner: nothing is checked before the yes', async () => {
    const w = await world({}, {}, false);
    w.as(w.lead);
    const asked = await w.call<{ approval: string }>('POST', '/v1/watches/F1', { spec: SPEC });
    expect([asked.status, asked.json.approval]).toEqual([200, 'pending']);
    for (const job of w.host.jobIds()) await w.host.runJob(job);
    w.as(ownerStanding());
    const after = await w.call<{ stats: { checks: number } }>('GET', '/v1/watches/F1');
    expect(after.json.stats.checks).toBe(0);
    await w.host.stop();
  });
});
