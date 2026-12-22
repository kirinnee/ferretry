import { describe, it } from 'bun:test';
import should from 'should';
import {
  admitCatchUp,
  type CatchUpFerret,
  type CatchUpLaunch,
  type CatchUpRead,
  type CatchUpRestart,
  decideCatchUp,
  MCP_CATCH_UP_GIVE_UP_MS,
  MCP_CATCH_UP_RETRY_CAP_MS,
  MCP_CATCH_UP_RETRY_MS,
  MCP_CATCH_UP_WINDOW_MS,
  McpCatchUp,
  type McpCatchUpPorts,
  restartKeeps,
} from '../../daemon/lib/mcp-catch-up.ts';

const idle: CatchUpFerret = {
  state: 'idle',
  mode: 'auto',
  runtime: 'claude-a',
  model: 'claude-opus-5-5',
  effort: 'high',
};
const busy: CatchUpFerret = { ...idle, state: 'working' };
const stopped: CatchUpFerret = { ...idle, state: 'stopped' };
const launch: CatchUpLaunch = { model: 'claude-opus-5-5', effort: 'high' };

type Rows = Readonly<Record<string, readonly string[]>>;
const pendingRows = (rows: Rows): Rows =>
  Object.fromEntries(
    Object.entries(rows).flatMap(([ferret, row]) => {
      const saved = JSON.parse(row[1]!);
      return saved.servers.length === 0
        ? []
        : [
            [
              ferret,
              ['v2', String(saved.refusedSince), String(saved.refusals), String(saved.notBefore), ...saved.servers],
            ],
          ];
    }),
  );

function world(overrides: Partial<McpCatchUpPorts> = {}, saved: Rows = {}) {
  const state = {
    now: 1_000,
    ferrets: new Map<string, CatchUpRead>([['a', idle]]),
    held: new Map<string, string>(),
    outcome: { ok: true } as CatchUpRestart,
    rows: saved,
    lane: 0,
    restarts: [] as string[],
    kept: [] as CatchUpLaunch[],
    listed: [] as string[],
    logs: [] as string[],
  };
  const ports: McpCatchUpPorts = {
    ferret: async id => state.ferrets.get(id),
    launch: async () => launch,
    held: async id => state.held.get(id),
    restart: async (ferret, runtime, keep) => {
      should(state.lane).eql(1);
      state.restarts.push(`${ferret}@${runtime}`);
      state.kept.push(keep);
      return state.outcome;
    },
    lane: async work => {
      state.lane += 1;
      try {
        return await work();
      } finally {
        state.lane -= 1;
      }
    },
    restarted: async (ferret, servers) => {
      should(state.lane).eql(0);
      state.listed.push(`${ferret}:${servers.join('+')}`);
    },
    store: {
      read: async () => state.rows,
      write: async rows => {
        state.rows = rows;
      },
    },
    now: () => state.now,
    log: event => state.logs.push(event),
    ...overrides,
  };
  return { state, ports, catchUp: new McpCatchUp(ports) };
}

const behind = async (catchUp: McpCatchUp, server = 'linear', ferrets: readonly string[] = ['a']): Promise<void> =>
  await catchUp.behind({ server, reason: 'signed-in', ferrets: [...ferrets] });

const count = (logs: readonly string[], event: string): number => logs.filter(entry => entry === event).length;

describe('decideCatchUp', () => {
  it('should restart an idle autonomous ferret on the runtime it is on', () => {
    should(decideCatchUp(idle)).eql({ act: 'restart', runtime: 'claude-a' });
  });

  it('should wait for a busy, starting or unreadable ferret', () => {
    should(decideCatchUp(busy)).eql({ act: 'wait' });
    should(decideCatchUp({ ...idle, state: 'starting' })).eql({ act: 'wait' });
    should(decideCatchUp(undefined)).eql({ act: 'wait' });
  });

  it('should never restart an interactive, unmarked, stopped, gone or runtime-less ferret', () => {
    should(decideCatchUp({ ...idle, mode: 'interactive' })).eql({ act: 'drop', why: 'interactive' });
    should(decideCatchUp({ state: 'idle', runtime: 'r' })).eql({ act: 'drop', why: 'interactive' });
    should(decideCatchUp(stopped)).eql({ act: 'drop', why: 'stopped' });
    should(decideCatchUp('gone')).eql({ act: 'drop', why: 'gone' });
    should(decideCatchUp({ state: 'idle', mode: 'auto' })).eql({ act: 'drop', why: 'no-runtime' });
  });
});

describe('restartKeeps', () => {
  it('should keep only exact explicitly recorded model and effort', () => {
    should(restartKeeps(idle, launch)).be.true();
    should(restartKeeps({ ...idle, model: 'claude-opus-5-5[1m]', effort: 'high' }, launch)).be.false();
    should(restartKeeps({ ...idle, model: 'opus' }, launch)).be.false();
    should(restartKeeps({ ...idle, model: undefined }, launch)).be.false();
    should(restartKeeps({ ...idle, effort: undefined }, launch)).be.false();
  });

  it('should not restart over a model or effort switched since, or one it cannot read', () => {
    should(restartKeeps({ ...idle, model: 'claude-sonnet-5-5' }, launch)).be.false();
    should(restartKeeps({ ...idle, model: 'sonnet' }, launch)).be.false();
    should(restartKeeps({ ...idle, effort: 'low' }, launch)).be.false();
    should(restartKeeps(idle, undefined)).be.false();
  });
});

describe('admitCatchUp', () => {
  it('should list each ferret once and skip a pair queued inside the window', () => {
    const queued = new Map([[JSON.stringify(['a', 'linear']), 0]]);
    should(admitCatchUp(queued, 'linear', ['a', 'b', 'b'], MCP_CATCH_UP_WINDOW_MS - 1)).eql(['b']);
    should(admitCatchUp(queued, 'linear', ['a'], MCP_CATCH_UP_WINDOW_MS)).eql(['a']);
    should(admitCatchUp(queued, 'sentry', ['a'], 1)).eql(['a']);
  });
});

describe('McpCatchUp', () => {
  it('should refuse replayed events while its persisted deduplication memory cannot be read', async () => {
    const w = world({
      store: {
        read: async () => {
          throw new Error('unreadable');
        },
        write: async () => {},
      },
    });
    await behind(w.catchUp);
    await w.catchUp.look();
    await w.catchUp.look();
    should(w.state.restarts).eql([]);
    should(count(w.state.logs, 'warden.mcp_catch_up_unsaved')).eql(1);
  });

  it('should recheck the screen after the final awaited ferret read at commit', async () => {
    let committing = false;
    const w = world({
      ferret: async () => {
        if (committing) w.state.held.set('a', 'opened during final read');
        return idle;
      },
      restart: async (_id, _runtime, _keep, allowed) => {
        committing = true;
        if (!(await allowed())) return { ok: false, code: 'held' };
        w.state.restarts.push('unsafe');
        return { ok: true };
      },
    });
    await behind(w.catchUp);
    await w.catchUp.look();
    should(w.state.restarts).eql([]);
  });

  it('should refuse again at commit when the owner opens the screen during move preflight', async () => {
    const w = world({
      restart: async (_ferret, _runtime, _keep, allowed) => {
        w.state.held.set('a', 'opened during preflight');
        if (!(await allowed())) return { ok: false, code: 'held' };
        w.state.restarts.push('unsafe');
        return { ok: true };
      },
    });
    await behind(w.catchUp);
    await w.catchUp.look();
    should(w.state.restarts).eql([]);
    should(pendingRows(w.state.rows).a).not.be.undefined();
  });

  for (const state of ['working', 'stopped'] as const) {
    it(`should refuse at commit when preflight finds the ferret ${state}`, async () => {
      const w = world({
        restart: async (_ferret, _runtime, _keep, allowed) => {
          w.state.ferrets.set('a', { ...idle, state });
          should(await allowed()).be.false();
          return { ok: false, code: 'changed' };
        },
      });
      await behind(w.catchUp);
      await w.catchUp.look();
      should(pendingRows(w.state.rows).a).not.be.undefined();
    });
  }

  it('should retain the full window after a long wait before completion', async () => {
    const before = world();
    before.state.ferrets.set('a', busy);
    await behind(before.catchUp);
    before.state.now += MCP_CATCH_UP_WINDOW_MS * 2;
    before.state.ferrets.set('a', idle);
    await before.catchUp.look();
    const after = world({}, before.state.rows);
    after.state.now = before.state.now + 60_000;
    await behind(after.catchUp);
    await after.catchUp.look();
    should(after.state.restarts).eql([]);
  });

  for (const raw of [
    null,
    [],
    { a: null },
    { a: ['v3', '{'] },
    { a: ['v3', '{}'] },
    { a: ['v2', '5', '0', '0', 'linear'] },
    { a: ['v2', '0', '-1', '0', 'linear'] },
  ]) {
    it(`should drop a damaged file or complete row (${JSON.stringify(raw)}) once`, async () => {
      const w = world({ store: { read: async () => raw as never, write: async () => {} } });
      await w.catchUp.look();
      await w.catchUp.look();
      should(w.state.restarts).eql([]);
      should(count(w.state.logs, 'warden.mcp_catch_up_damaged')).eql(1);
    });
  }

  it('should keep queued work when the owner opens the screen during launch-facts', async () => {
    const w = world({
      launch: async () => {
        w.state.held.set('a', 'owner opened screen');
        return launch;
      },
    });
    await behind(w.catchUp);
    await w.catchUp.look();
    should(w.state.restarts).eql([]);
    should(Object.keys(w.state.rows)).containEql('a');
  });

  for (const timing of ['NaN', '-1', 'Infinity', '', '1.5', '9007199254740992']) {
    it(`should discard a damaged saved timing (${timing}) once without scheduling it`, async () => {
      const w = world({}, { a: ['v2', '0', '0', timing, 'linear'] });
      await w.catchUp.look();
      await w.catchUp.look();
      should(w.state.restarts).eql([]);
      should(count(w.state.logs, 'warden.mcp_catch_up_damaged')).eql(1);
    });
  }

  it('should remember a completed pair across boot and prune it after ten minutes', async () => {
    const before = world();
    await behind(before.catchUp);
    await before.catchUp.look();
    const after = world({}, before.state.rows);
    after.state.now += 60_000;
    await behind(after.catchUp);
    await after.catchUp.look();
    should(after.state.restarts).eql([]);
    after.state.now += MCP_CATCH_UP_WINDOW_MS;
    await after.catchUp.look();
    should(after.state.rows).eql({});
    await behind(after.catchUp);
    await after.catchUp.look();
    should(after.state.restarts).have.length(1);
  });

  it('should restart a quiet ferret once for every server it is owed, keeping model and effort', async () => {
    const { state, catchUp } = world();
    await behind(catchUp);
    await behind(catchUp, 'sentry');

    await catchUp.look();
    await catchUp.look();

    should(state.restarts).eql(['a@claude-a']);
    should(state.kept).eql([launch]);
    should(state.listed).eql(['a:linear+sentry']);
    should(pendingRows(state.rows)).eql({});
  });

  it('should keep a busy ferret until it is quiet, never interrupting it', async () => {
    const { state, catchUp } = world();
    state.ferrets.set('a', busy);
    await behind(catchUp);

    await catchUp.look();
    should(state.restarts).eql([]);
    state.ferrets.set('a', idle);
    await catchUp.look();

    should(state.restarts).eql(['a@claude-a']);
  });

  for (const [what, read] of [
    ['interactive', { ...idle, mode: 'interactive' }],
    ['stopped', stopped],
  ] as const) {
    it(`should drop an ${what} ferret without restarting it, even if it changes later`, async () => {
      const { state, catchUp } = world();
      state.ferrets.set('a', read);
      await behind(catchUp);

      await catchUp.look();
      state.ferrets.set('a', idle);
      await catchUp.look();

      should(state.restarts).eql([]);
      should(pendingRows(state.rows)).eql({});
      should(state.logs).containEql('warden.mcp_catch_up_dropped');
    });
  }

  it('should wait on a ferret that cannot be read', async () => {
    const { state, catchUp } = world({
      ferret: async () => {
        throw new Error('unreadable');
      },
    });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should not restart a ferret whose screen a person holds, and do it once the screen is free', async () => {
    const { state, catchUp } = world();
    state.held.set('a', 'someone has its own screen open');
    await behind(catchUp);

    await catchUp.look();
    should(state.restarts).eql([]);
    state.held.delete('a');
    await catchUp.look();

    should(state.restarts).eql(['a@claude-a']);
  });

  it('should ask again who holds the screen inside the lane', async () => {
    const answers = [undefined, 'someone opened it'];
    const { state, catchUp } = world({ held: async () => answers.shift() });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should read a hold check that fails as held', async () => {
    const { state, catchUp } = world({
      held: async () => {
        throw new Error('terminals down');
      },
    });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should not act while the pre-act check holds, or cannot be made', async () => {
    let answer: () => Promise<string | undefined> = async () => 'offline';
    const { state, catchUp } = world({ holdActs: async () => await answer() });
    await behind(catchUp);

    await catchUp.look();
    answer = async () => {
      throw new Error('unreadable');
    };
    await catchUp.look();
    should(state.restarts).eql([]);
    answer = async () => undefined;
    await catchUp.look();

    should(state.restarts).eql(['a@claude-a']);
  });

  it('should never touch a ferret that stopped while the holds were read', async () => {
    const reads: CatchUpRead[] = [idle, stopped];
    const { state, catchUp } = world({ ferret: async () => reads.shift() });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should not restart a ferret that launched by itself, before or during the look', async () => {
    const { state, catchUp } = world();
    await behind(catchUp);
    await catchUp.launched('a');
    await catchUp.look();
    should(state.restarts).eql([]);
    should(pendingRows(state.rows)).eql({});

    const during = world({
      launch: async () => {
        await during.catchUp.launched('a');
        return launch;
      },
    });
    await behind(during.catchUp);
    await during.catchUp.look();
    should(during.state.restarts).eql([]);
  });

  it('should not queue the same ferret and server twice inside the window', async () => {
    const { state, catchUp } = world();
    await behind(catchUp);
    await catchUp.look();
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).have.length(1);

    state.now += MCP_CATCH_UP_WINDOW_MS;
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).have.length(2);
  });

  it('should never retry a refused restart inside its wait, and wait longer each time up to the cap', async () => {
    const { state, catchUp } = world();
    state.outcome = { ok: false, code: 'refused' };
    await behind(catchUp);
    await catchUp.look();

    let wait = MCP_CATCH_UP_RETRY_MS;
    for (let tries = 1; tries <= 8; tries += 1) {
      state.now += wait - 1;
      await catchUp.look();
      should(state.restarts).have.length(tries);
      state.now += 1;
      await catchUp.look();
      should(state.restarts).have.length(tries + 1);
      wait = Math.min(wait * 2, MCP_CATCH_UP_RETRY_CAP_MS);
    }
    should(state.listed).eql([]);
  });

  it('should never touch a ferret that stopped during the wait after a refusal', async () => {
    const { state, catchUp } = world();
    state.outcome = { ok: false, code: 'refused' };
    await behind(catchUp);
    await catchUp.look();
    state.ferrets.set('a', stopped);
    state.now += MCP_CATCH_UP_RETRY_CAP_MS;
    await catchUp.look();
    should(state.restarts).have.length(1);
  });

  it('should give a ferret up after a day of refusals, and say so once', async () => {
    const { state, catchUp } = world();
    state.outcome = { ok: false, code: 'refused' };
    await behind(catchUp);
    await catchUp.look();

    state.now += MCP_CATCH_UP_GIVE_UP_MS;
    await catchUp.look();
    await catchUp.look();

    should(state.restarts).have.length(1);
    should(count(state.logs, 'warden.mcp_catch_up_gave_up')).eql(1);
    should(pendingRows(state.rows)).eql({});
  });

  it('should not restart a ferret whose model a restart would change', async () => {
    const { state, catchUp } = world();
    state.ferrets.set('a', { ...idle, model: 'claude-sonnet-5-5' });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
    should(state.logs).containEql('warden.mcp_catch_up_waiting');
  });

  it('should not restart while what it runs on cannot be read', async () => {
    const { state, catchUp } = world({
      launch: async () => {
        throw new Error('unreadable');
      },
    });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should keep what is waiting across a daemon restart, the day of refusals included', async () => {
    const before = world();
    before.state.outcome = { ok: false, code: 'refused' };
    await behind(before.catchUp);
    await before.catchUp.look();
    should(pendingRows(before.state.rows)).eql({ a: ['v2', '1000', '1', '61000', 'linear'] });

    const after = world({}, before.state.rows);
    after.state.now += MCP_CATCH_UP_RETRY_MS;
    await after.catchUp.look();
    should(after.state.listed).eql(['a:linear']);

    const old = world({}, before.state.rows);
    old.state.now += MCP_CATCH_UP_GIVE_UP_MS;
    await old.catchUp.look();
    should(old.state.restarts).eql([]);
  });

  it('should preserve the refusal wait and growing backoff across a daemon restart', async () => {
    const before = world();
    before.state.outcome = { ok: false, code: 'refused' };
    await behind(before.catchUp);
    await before.catchUp.look();
    const after = world({}, before.state.rows);
    after.state.outcome = { ok: false, code: 'refused' };
    after.state.now += MCP_CATCH_UP_RETRY_MS - 1;
    await after.catchUp.look();
    should(after.state.restarts).eql([]);
    after.state.now += 1;
    await after.catchUp.look();
    should(after.state.restarts).have.length(1);
    after.state.now += MCP_CATCH_UP_RETRY_MS;
    await after.catchUp.look();
    should(after.state.restarts).have.length(1);
  });

  it('should not bring back a saved row for a ferret that launched before the rows were read', async () => {
    const { state, catchUp } = world({}, { a: ['0', 'linear'], b: ['0'] });
    await catchUp.launched('a');
    await catchUp.look();
    should(state.restarts).eql([]);
  });

  it('should read the saved rows again after a failed read, and never write over unread ones', async () => {
    let broken = true;
    const writes: Rows[] = [];
    const { state, catchUp } = world({
      store: {
        read: async () => {
          if (broken) throw new Error('damaged');
          return { b: ['0', 'sentry'] };
        },
        write: async rows => {
          writes.push(rows);
        },
      },
    });
    await behind(catchUp);
    await catchUp.launched('a');
    should(writes).eql([]);
    should(state.logs).containEql('warden.mcp_catch_up_unsaved');

    broken = false;
    await behind(catchUp, 'linear', ['c']);
    should(pendingRows(writes.at(-1)!)).eql({
      b: ['v2', '0', '0', '0', 'sentry'],
      c: ['v2', '0', '0', '1000', 'linear'],
    });
  });

  it('should refuse without a durable claim and retry queued work after writes recover', async () => {
    let broken = true;
    let rows: Rows = {};
    const { state, catchUp } = world({
      store: {
        read: async () => rows,
        write: async saved => {
          if (broken) throw new Error('read only');
          rows = saved;
        },
      },
    });
    await behind(catchUp);
    await catchUp.look();
    should(state.restarts).eql([]);
    should(state.logs).containEql('warden.mcp_catch_up_unsaved');
    broken = false;
    await catchUp.look();
    should(state.restarts).eql(['a@claude-a']);
  });

  it('should retain a durable claim across boot when completion cannot be saved', async () => {
    let rows: Rows = {};
    let completed = false;
    const before = world({
      store: {
        read: async () => rows,
        write: async saved => {
          if (completed) throw new Error('disk became read only');
          rows = saved;
        },
      },
      restart: async () => {
        before.state.restarts.push('a@claude-a');
        completed = true;
        return { ok: true };
      },
    });
    await behind(before.catchUp);
    await before.catchUp.look();
    should(before.state.restarts).have.length(1);
    const after = world({}, rows);
    after.state.now += 60_000;
    await behind(after.catchUp);
    await after.catchUp.look();
    should(after.state.restarts).eql([]);
    after.state.now += MCP_CATCH_UP_WINDOW_MS;
    await after.catchUp.look();
    should(after.state.restarts).have.length(1);
  });

  it('should back off when the restart throws, and survive a listing that throws', async () => {
    const thrown = world({
      restart: async () => {
        throw new Error('boom');
      },
    });
    await behind(thrown.catchUp);
    await thrown.catchUp.look();
    should(thrown.state.logs).containEql('warden.mcp_catch_up_waiting');

    const unlisted = world({
      restarted: async () => {
        throw new Error('state unwritable');
      },
    });
    await behind(unlisted.catchUp);
    await unlisted.catchUp.look();
    await unlisted.catchUp.look();
    should(unlisted.state.restarts).have.length(1);
  });

  it('should do nothing where Ferrets cannot restart, and say so once', async () => {
    const { state, catchUp } = world({ restart: undefined });
    await behind(catchUp);
    await behind(catchUp, 'sentry');
    await catchUp.look();
    should(state.logs).eql(['warden.mcp_catch_up_unavailable']);
  });

  it('should say once that the Restart CLI is not available when a restart answers so', async () => {
    const { state, catchUp } = world();
    state.outcome = { ok: false, code: 'plugin_unavailable' };
    await behind(catchUp);
    await catchUp.look();
    state.now += MCP_CATCH_UP_RETRY_MS;
    await catchUp.look();
    should(count(state.logs, 'warden.mcp_catch_up_unavailable')).eql(1);
  });

  it('should run one look at a time', async () => {
    const { state, catchUp } = world();
    await behind(catchUp);
    await Promise.all([catchUp.look(), catchUp.look()]);
    should(state.restarts).have.length(1);
  });
});

describe('MCP catch-up advice while restarts are held', () => {
  it('should list only proved live outdated ferrets without making any claim or restart', async () => {
    const w = world({ holdActs: async () => 'off' });
    w.state.ferrets.set('busy', busy);
    w.state.ferrets.set('stopped', stopped);
    w.state.ferrets.set('gone', 'gone');
    await behind(w.catchUp, 'linear', ['a', 'busy', 'stopped', 'gone', 'unreadable']);
    const before = structuredClone(w.state.rows);
    should(await w.catchUp.outdated()).eql([
      { ferret: 'a', servers: ['linear'] },
      { ferret: 'busy', servers: ['linear'] },
    ]);
    should(w.state.rows).eql(before);
    should(w.state.restarts).eql([]);
    await w.catchUp.launched('a');
    should(await w.catchUp.outdated()).eql([{ ferret: 'busy', servers: ['linear'] }]);
  });
});
