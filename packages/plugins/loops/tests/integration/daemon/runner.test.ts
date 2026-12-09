/** The runner inside the real loops daemon: the jobs the host runs, the SQL the worker builds, Ferrets as a fake that records. */
import { describe, test } from 'bun:test';
import should from 'should';
import type { FerretId, StartRequest } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { ok } from '@ferretry/std';
import { PROJECT, ROUNDS, world } from '../../support/world.ts';

/** F0's behaviour: the start of a request id is the ferret that id reserved (the stock fake mints a new one). */
class Recording extends FakeFerrets {
  readonly origins: unknown[] = [];
  readonly #reserved = new Map<string, FerretId>();
  override async reserve(requestId: string, digest: string) {
    const answer = await super.reserve(requestId, digest);
    if (answer.ok) this.#reserved.set(requestId, answer.value);
    return answer;
  }
  override async start(request: StartRequest, origin?: unknown, call?: { readonly requestId: string }) {
    this.origins.push(origin);
    this.starts.push(request);
    const id = this.#reserved.get(call?.requestId ?? '');
    if (id === undefined) throw new Error('a start with no reservation');
    this.add({ id, state: 'working', folder: request.folder });
    return ok(id);
  }
}

const MINUTE = 60_000;

describe('the runner in the daemon', () => {
  test('an enabled cron loop starts exactly one ferret at its slot, as an agent, with the loop brief; a second beat adds none', async () => {
    const clock = fixedClock('2026-12-09T16:56:00Z');
    const ferrets = new Recording();
    const w = await world(
      { loops: { rounds: { ...ROUNDS, project: PROJECT, on: { every: '0 9 * * 1-5' } } } },
      { clock, ferrets, uses: { projects: { find: async () => ({ path: '/work/ferretry' }) } } },
    );
    w.db.exec("UPDATE loops SET state = 'on'");
    await w.host.runJob('loops-runner-boot');
    should(ferrets.starts).have.length(0);
    should(w.db.rows<{ next_at: number }>('SELECT next_at FROM loops WHERE slug = ?', ['rounds'])[0]?.next_at).equal(
      Date.parse('2026-12-09T17:00:00Z'),
    );
    await clock.advance(5 * MINUTE);
    await w.host.runJob('loops-runner');
    await w.host.runJob('loops-runner');
    should(ferrets.starts).have.length(1);
    should(ferrets.origins).eql([{ kind: 'agent' }]);
    should(ferrets.starts[0]).containEql({ folder: '/work/ferretry', runtime: 'claude-sonnet', by: 'ferret' });
    should(ferrets.starts[0]?.prompt).containEql('Review the PR named in the trigger.');
    const runs = w.db.rows<{ run_id: string; state: string; trigger_key: string; ferret: string }>(
      'SELECT run_id, state, trigger_key, ferret FROM runs',
    );
    should(runs.map(run => [run.run_id, run.state, run.trigger_key])).eql([
      ['L1:r1', 'running', '2026-12-09T09:00-08:00'],
    ]);
    should(ferrets.starts.length).equal(1);
    should((runs[0]?.ferret as FerretId | undefined) !== undefined).equal(true);
    await w.host.stop();
  });

  test('a loop whose project has no folder is refused with that sentence, and nothing starts', async () => {
    const clock = fixedClock('2026-12-09T16:56:00Z');
    const ferrets = new Recording();
    const w = await world({ loops: { rounds: { ...ROUNDS, on: { every: '0 9 * * 1-5' } } } }, { clock, ferrets });
    w.db.exec("UPDATE loops SET state = 'on'");
    await w.host.runJob('loops-runner-boot');
    await clock.advance(5 * MINUTE);
    await w.host.runJob('loops-runner');
    should(ferrets.starts).have.length(0);
    should(w.db.rows<{ state: string; reason_class: string }>('SELECT state, reason_class FROM runs')[0]).eql({
      state: 'failed',
      reason_class: 'blocked',
    });
    await w.host.stop();
  });

  test('`fy loop halt --all` stops every start: nothing is queued and nothing runs', async () => {
    const clock = fixedClock('2026-12-09T16:56:00Z');
    const ferrets = new Recording();
    const w = await world(
      { loops: { rounds: { ...ROUNDS, project: PROJECT, on: { every: '0 9 * * 1-5' } } } },
      { clock, ferrets, uses: { projects: { find: async () => ({ path: '/work/ferretry' }) } } },
    );
    w.db.exec("UPDATE loops SET state = 'on'");
    await w.host.runJob('loops-runner-boot');
    await w.call('POST', '/v1/loop-halt', { action: 'halt' });
    await clock.advance(5 * MINUTE);
    await w.host.runJob('loops-runner');
    should(ferrets.starts).have.length(0);
    should(w.db.rows<{ state: string }>('SELECT state FROM runs')).have.length(0);
    await w.host.stop();
  });
});
