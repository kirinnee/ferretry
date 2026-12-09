import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { LoopRow, LoopWriteAnswer } from '../../contract/index.ts';
import { loopsDaemon } from '../../daemon/index.ts';
import { memoryDb } from '../support/memory-db.ts';

/**
 * The verbs over the daemon half as it is wired: the kernel's REAL config writer (a held loosening is the kernel's, judged by
 * `loosens.ts` and by who is asking), the real routes and the store's SQL over an in-process double of the worker database.
 * Gate's judge is modelled as it answers: the owner at the machine applies a loosening, an agent or a remote device holds it.
 */

const UNFILED = 'unfiled';
const PROJECT = '7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10';
const ROUNDS = {
  project: UNFILED,
  title: 'Review rounds',
  goal: 'Each PR reaches READY',
  runtime: 'claude-sonnet',
  brief: 'Review the PR named in the trigger.',
  on: { every: '0 9 * * 1-5' },
  tz: 'America/Los_Angeles',
  budget: { minutes: 30, runsPerDay: 8 },
  stop: { maxRuns: 5, haltAfter: 2 },
  enabled: true,
};

const judge = (input: {
  readonly actor: string;
  readonly standing?: { readonly governance?: { readonly governed?: boolean } };
}) =>
  input.actor === 'owner-tools' && input.standing?.governance?.governed === false
    ? ('apply' as const)
    : ('hold' as const);

async function world(config: Record<string, unknown> = { loops: { rounds: ROUNDS } }) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('fy-lead') });
  ferrets.add({ id: ferretId('fy-helper'), parent: ferretId('fy-lead') });
  ferrets.add({ id: ferretId('fy-other') });
  const db = memoryDb();
  // `rounds` (L1) was made by fy-lead; `by-hand` (L2) is the owner's.
  db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('rounds', 'unfiled', 'on', 'fy-lead')");
  db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('by-hand', 'unfiled', 'off', 'owner')");
  let who = ownerStanding();
  const gate = Object.assign(new StandInAdmission(() => who), { judgeConfigWrite: judge });
  const host = await testHost({ plugins: [loopsDaemon(async () => db)], gate, fakes: { ferrets }, config });
  const as = (standing: typeof who) => {
    who = standing;
  };
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const response = await host.request(method, path, body === undefined ? {} : { body });
    return { status: response.status, json: response.json<T>() };
  };
  const show = async (id = 'L1') => (await call<LoopRow>('GET', `/v1/loops/${id}`)).json;
  return {
    host,
    db,
    as,
    call,
    show,
    lead: ferretStanding(ferretId('fy-lead')),
    helper: ferretStanding(ferretId('fy-helper')),
    other: ferretStanding(ferretId('fy-other')),
  };
}

describe('a ferret changes the loop it made', () => {
  test("an agent's new `brief:` on an ON loop is held, and the loop does not change", async () => {
    const w = await world();
    w.as(w.lead);
    const answer = await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/edit', { brief: 'Do something else.' });
    expect(answer.status).toBe(200);
    expect(answer.json.outcome).toBe('held');
    expect(answer.json.sentences).toEqual(['brief changed']);
    w.as(ownerStanding());
    expect((await w.show()).definition.brief).toBe('Review the PR named in the trigger.');
    await w.host.stop();
  });

  test.each([
    ['a different cron', { on: { every: '0 8 * * 1-5' } }],
    ['a zone', { tz: 'UTC' }],
    ['a trigger of another kind', { on: { event: 'pr.opened' } }],
  ])('any change to `on` or `tz` is held: %s', async (_name, edit) => {
    const w = await world();
    w.as(w.lead);
    const answer = await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/edit', edit);
    expect(answer.json.outcome).toBe('held');
    w.as(ownerStanding());
    const loop = await w.show();
    expect(loop.definition.on).toEqual({ every: '0 9 * * 1-5' });
    expect(loop.definition.tz).toBe('America/Los_Angeles');
    await w.host.stop();
  });

  test('a smaller budget applies at once, and a bigger or equal one is refused by `tighten`', async () => {
    const w = await world();
    w.as(w.lead);
    const lowered = await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/tighten', {
      budget: { minutes: 10 },
      stop: { maxRuns: 3 },
    });
    expect(lowered.json.outcome).toBe('applied');
    w.as(ownerStanding());
    const loop = await w.show();
    expect(loop.definition.budget.minutes).toBe(10);
    expect(loop.definition.stop.maxRuns).toBe(3);
    w.as(w.lead);
    expect((await w.call('POST', '/v1/loops/L1/tighten', { budget: { minutes: 20 } })).status).toBe(422);
    expect((await w.call('POST', '/v1/loops/L1/tighten', { budget: { minutes: 10 } })).status).toBe(422);
    await w.host.stop();
  });

  test('`edit` with a smaller number would still be a tightening, but a raise through `edit` is not even possible: budget is not an edit field', async () => {
    const w = await world();
    w.as(w.lead);
    expect((await w.call('POST', '/v1/loops/L1/edit', { budget: { minutes: 90 } })).status).toBe(400);
    await w.host.stop();
  });

  test('`stop` writes `enabled: false` in the file AND the row, so a reboot agrees', async () => {
    const w = await world();
    w.as(w.lead);
    const stopped = await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/stop');
    expect(stopped.json.outcome).toBe('applied');
    w.as(ownerStanding());
    const loop = await w.show();
    expect(loop.definition.enabled).toBe(false);
    expect(loop.state).toBe('off');
    expect(w.db.rows<{ state: string }>("SELECT state FROM loops WHERE slug = 'rounds'")[0]?.state).toBe('off');
    await w.host.stop();
  });

  test('a paused loop shows as paused, and only the owner resumes it', async () => {
    const w = await world();
    w.as(w.lead);
    expect((await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/pause')).json.outcome).toBe('applied');
    expect((await w.call('POST', '/v1/loops/L1/pause')).status).toBe(409);
    expect((await w.call('POST', '/v1/loops/L1/resume')).status).toBe(403);
    w.as(ownerStanding());
    expect((await w.show()).state).toBe('paused');
    expect((await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/resume')).json.outcome).toBe('applied');
    expect((await w.show()).state).toBe('on');
    await w.host.stop();
  });
});

describe('who may touch which loop', () => {
  test('a ferret cannot pause, stop, tighten or edit a loop neither it nor its lead created', async () => {
    const w = await world();
    w.as(w.other);
    for (const [path, body] of [
      ['pause', undefined],
      ['stop', undefined],
      ['tighten', { budget: { minutes: 5 } }],
      ['edit', { title: 'Mine now' }],
    ] as const) {
      const refused = await w.call('POST', `/v1/loops/L1/${path}`, body ?? {});
      expect([path, refused.status]).toEqual([path, 403]);
    }
    w.as(ownerStanding());
    expect((await w.show()).state).toBe('on');
    await w.host.stop();
  });

  test("a ferret may change a loop its LEAD created, and no ferret may change the owner's", async () => {
    const w = await world();
    w.as(w.helper);
    expect((await w.call<LoopWriteAnswer>('POST', '/v1/loops/L1/pause')).json.outcome).toBe('applied');
    expect((await w.call('POST', '/v1/loops/L2/pause')).status).toBe(403);
    await w.host.stop();
  });

  test("a loop's own live run may pause and stop THAT loop, never tighten it", async () => {
    const w = await world();
    w.db.exec(
      `INSERT INTO runs (run_id, loop_id, project, trigger_key, round, state, ferret) VALUES ('L2:r1', 'L2', 'unfiled', 'k', 1, 'running', 'fy-other')`,
    );
    w.db.exec("UPDATE loops SET state = 'on' WHERE slug = 'by-hand'");
    w.as(w.other);
    expect((await w.call('POST', '/v1/loops/L2/tighten', { budget: { minutes: 5 } })).status).toBe(403);
    expect((await w.call('POST', '/v1/loops/L2/pause')).status).toBe(200);
    await w.host.stop();
  });

  test('a ferret cannot resume, write project limits or pull the brake (owner-only routes)', async () => {
    const w = await world();
    w.as(w.lead);
    expect((await w.call('POST', '/v1/loops/L1/resume')).status).toBe(403);
    expect((await w.call('PATCH', `/v1/loop-settings/${UNFILED}`, { set: { concurrentRuns: 1 } })).status).toBe(403);
    expect((await w.call('POST', '/v1/loop-halt', { action: 'halt' })).status).toBe(403);
    await w.host.stop();
  });
});

describe('a new loop', () => {
  const NEW = { template: 'review-rounds', project: UNFILED, runtime: 'claude-sonnet' };

  test("a ferret's new loop is held ONCE (created and switched on by one owner OK), and has an id at once", async () => {
    const w = await world();
    w.as(w.lead);
    const made = await w.call<LoopWriteAnswer>('POST', '/v1/loops', NEW);
    expect(made.status).toBe(200);
    expect(made.json.outcome).toBe('held');
    expect(made.json.slug).toBe('review-rounds-for-my-prs');
    expect(
      w.db.rows<{ creator: string; state: string }>(
        "SELECT creator, state FROM loops WHERE slug = 'review-rounds-for-my-prs'",
      )[0],
    ).toEqual({
      creator: 'fy-lead',
      state: 'off',
    });
    // nothing runs: it has no file in effect, so it is not even listed
    w.as(ownerStanding());
    expect((await w.call('GET', `/v1/loops/${made.json.id}`)).status).toBe(404);
    await w.host.stop();
  });

  test("the owner's new loop is written switched OFF, in effect at once, for them to read and turn on", async () => {
    const w = await world();
    const made = await w.call<LoopWriteAnswer>('POST', '/v1/loops', { ...NEW, project: PROJECT, title: 'My reviews' });
    expect(made.json.outcome).toBe('applied');
    expect(made.json.slug).toBe('my-reviews');
    const loop = await w.show(made.json.id);
    expect(loop.state).toBe('off');
    expect(loop.definition.enabled).toBe(false);
    expect(loop.project).toBe(PROJECT);
    expect(loop.creator).toBe('owner');
    await w.host.stop();
  });

  test('a second loop with the same title gets its own file name; a named slug that is taken is refused', async () => {
    const w = await world();
    const first = await w.call<LoopWriteAnswer>('POST', '/v1/loops', NEW);
    const second = await w.call<LoopWriteAnswer>('POST', '/v1/loops', NEW);
    expect([first.json.slug, second.json.slug]).toEqual(['review-rounds-for-my-prs', 'review-rounds-for-my-prs-2']);
    expect((await w.call('POST', '/v1/loops', { ...NEW, slug: 'rounds' })).status).toBe(409);
    await w.host.stop();
  });

  test('a loop with no brief, goal or title (and no template) is refused, and leaves no row behind', async () => {
    const w = await world();
    const before = w.db.rows<{ n: number }>('SELECT count(*) AS n FROM loops')[0]?.n;
    expect((await w.call('POST', '/v1/loops', { project: UNFILED, runtime: 'claude-sonnet' })).status).toBe(400);
    expect(w.db.rows<{ n: number }>('SELECT count(*) AS n FROM loops')[0]?.n).toBe(before);
    await w.host.stop();
  });

  test('a ferret may have at most ten loops', async () => {
    const w = await world();
    w.as(w.other);
    for (let n = 0; n < 10; n += 1)
      expect((await w.call('POST', '/v1/loops', { ...NEW, slug: `mine-${String(n)}` })).status).toBe(200);
    expect((await w.call('POST', '/v1/loops', { ...NEW, slug: 'one-too-many' })).status).toBe(409);
    await w.host.stop();
  });
});

describe('project loop settings', () => {
  const settingsPath = `/v1/loop-settings/${PROJECT}`;
  /** A paired device without the owner at the machine: its loosening is held, as Gate holds one with no passkey proof. */
  const remote = deviceStanding('dev_a');

  test('a lower applies at once and a raise is held (a device without a fresh passkey)', async () => {
    const w = await world();
    w.as(remote);
    const lowered = await w.call<{ outcome: string; settings: Record<string, unknown> }>('PATCH', settingsPath, {
      set: { concurrentRuns: 2, 'run.minutes': 10 },
    });
    expect(lowered.json.outcome).toBe('applied');
    expect(lowered.json.settings.concurrentRuns).toBe(2);
    const raised = await w.call<{ outcome: string; sentences: string[]; settings: Record<string, unknown> }>(
      'PATCH',
      settingsPath,
      { set: { concurrentRuns: 9 } },
    );
    expect(raised.json.outcome).toBe('held');
    expect(raised.json.sentences).toEqual(['concurrentRuns goes up from 2 to 9']);
    // the tighter file stays in effect
    expect(
      (await w.call<{ settings: Record<string, unknown> }>('GET', settingsPath)).json.settings.concurrentRuns,
    ).toBe(2);
    await w.host.stop();
  });

  test('the owner at the machine may raise, a project with no file reads as the defaults, and `machine` is a scope too', async () => {
    const w = await world();
    const read = await w.call<{ file: string; settings: Record<string, unknown> }>('GET', settingsPath);
    expect(read.json.file).toBe('absent');
    expect(read.json.settings.concurrentRuns).toBe(4);
    const raised = await w.call<{ outcome: string }>('PATCH', settingsPath, { set: { concurrentRuns: 9 } });
    expect(raised.json.outcome).toBe('applied');
    const machine = await w.call<{ outcome: string; settings: Record<string, unknown> }>(
      'PATCH',
      '/v1/loop-settings/machine',
      { set: { usdPerDay: 10 } },
    );
    expect([machine.json.outcome, machine.json.settings.usdPerDay]).toEqual(['applied', 10]);
    await w.host.stop();
  });

  test('a key that is not a setting is refused, and so is a scope that is not a project', async () => {
    const w = await world();
    expect((await w.call('PATCH', settingsPath, { set: { nonsense: 1 } })).status).toBe(400);
    expect((await w.call('GET', '/v1/loop-settings/not-a-project')).status).toBe(400);
    await w.host.stop();
  });
});

describe('a runs page asks for a whole-number limit', () => {
  test.each(['-1', 'abc', '1.5'])('limit=%s is refused', async limit => {
    const w = await world();
    const refused = await w.host.request('GET', '/v1/loops/L1/runs', { query: { limit } });
    expect(refused.status).toBe(400);
    await w.host.stop();
  });

  test('a limit of 0 reads one run, and a good limit pages', async () => {
    const w = await world();
    expect((await w.host.request('GET', '/v1/loops/L1/runs', { query: { limit: '0' } })).status).toBe(200);
    expect((await w.host.request('GET', '/v1/loops/L1/runs', { query: { limit: '10' } })).status).toBe(200);
    await w.host.stop();
  });
});

describe('the brake', () => {
  test('the owner halts and clears; a list says so while all loops are halted', async () => {
    const w = await world();
    const halted = await w.call<{ halted: { by: string } | null }>('POST', '/v1/loop-halt', { action: 'halt' });
    expect(halted.json.halted?.by).toBe('owner');
    expect((await w.call<{ halted: unknown }>('GET', '/v1/loops')).json.halted).not.toBeNull();
    expect((await w.call<{ halted: unknown }>('POST', '/v1/loop-halt', { action: 'clear' })).json.halted).toBeNull();
    await w.host.stop();
  });
});

describe('a loop file moves its row', () => {
  test('a hand-made file in effect gets a row owned by the owner, and `enabled: true` turns an off row on at boot', async () => {
    const w = await world({ loops: { rounds: ROUNDS, 'new-file': { ...ROUNDS, title: 'Hand made', enabled: true } } });
    const row = w.db.rows<{ creator: string; state: string }>(
      "SELECT creator, state FROM loops WHERE slug = 'new-file'",
    )[0];
    expect(row).toEqual({ creator: 'owner', state: 'on' });
    await w.host.stop();
  });

  test('a file that is off turns an on row off, and a paused loop whose file stays enabled stays paused', async () => {
    const w = await world({ loops: { rounds: { ...ROUNDS, enabled: false }, 'by-hand': ROUNDS } });
    expect(w.db.rows<{ state: string }>("SELECT state FROM loops WHERE slug = 'rounds'")[0]?.state).toBe('off');
    expect(w.db.rows<{ state: string }>("SELECT state FROM loops WHERE slug = 'by-hand'")[0]?.state).toBe('on');
    await w.host.stop();
    const paused = await world();
    paused.db.exec("UPDATE loops SET state = 'paused' WHERE slug = 'rounds'");
    const again = await testHost({
      plugins: [loopsDaemon(async () => paused.db)],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: { ferrets: new FakeFerrets() },
      config: { loops: { rounds: ROUNDS } },
    });
    expect(paused.db.rows<{ state: string }>("SELECT state FROM loops WHERE slug = 'rounds'")[0]?.state).toBe('paused');
    await again.stop();
    await paused.host.stop();
  });
});
