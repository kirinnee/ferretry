import { describe, it } from 'bun:test';
import should from 'should';
import { MCP_WRAPPER_SWEEP_MS, McpFerretsBehind } from '../../contract/index.ts';
import { runningWrapperLaunches } from '../../daemon/adapters/wrapper-launches.ts';
import { wrappersFeature } from '../../daemon/features/wrappers/index.ts';
import { FakeClock, FakeLauncher, settle } from '../support/wrapper-fakes.ts';

const URL_A = 'https://a.example.test/mcp';

type Live = { state: string; handle?: string; at?: string };

/** The real wrappers feature and running-launch reader, with the McpFerretsBehind events it publishes collected. */
function world() {
  const clock = new FakeClock();
  const jobs: { run(input: object): Promise<unknown> }[] = [];
  const events: { server: string; reason: string; ferrets: string[] }[] = [];
  const live = new Map<string, Live>();
  let signedIn = true;
  let n = 0;
  const hooks = { wrappedBy: undefined as undefined | ((id: string) => Promise<void>), reads: 0 };
  const feature = wrappersFeature({
    kernel: {
      clock: { nowMs: () => clock.nowMs(), after: (d: number, fn: () => void) => clock.after(d, fn) },
      hosted: {},
      log: { warn: () => undefined },
      spawn: {},
      config: { file: () => undefined },
      lifecycle: { onStop: () => undefined },
      events: {
        publish: (event: unknown, payload: { server: string; reason: string; ferrets: string[] }) => {
          if (event !== McpFerretsBehind) return;
          events.push(payload);
        },
      },
      state: { read: async () => ({ ok: true, value: undefined }), write: async () => undefined },
      jobs: { add: (job: { run(input: object): Promise<unknown> }) => void jobs.push(job) },
    } as never,
    oauth: {
      renewAhead: async () => undefined,
      signInRequired: async () => undefined,
      accessExpiry: async () => undefined,
    } as never,
    vault: { mintedValue: async () => 'fake' } as never,
    execPath: '/bin/fyd',
    enabled: () => true,
    credential: () => String(++n).padStart(43, 'k'),
    launcher: new FakeLauncher(),
  });
  const port = {
    list: async () => [...live].map(([id, f]) => ({ id, state: f.state, harness: 'claude-code', folder: `/w/${id}` })),
    handle: async (id: string) => live.get(id)?.handle,
    launchRecord: async (id: string) => {
      const at = live.get(id)?.at;
      return at === undefined ? undefined : { at };
    },
  };
  feature.keep({
    running: async () => await runningWrapperLaunches(port as never),
    wrappedBy: async subject => {
      hooks.reads += 1;
      await hooks.wrappedBy?.(String(subject.ferret));
      return new Set(signedIn ? ['linear'] : []);
    },
    resolve: async () => ({ url: URL_A, access: 'ACCESS' }),
  });
  // `ferret.changed`: the committed hook MCP listens to
  const changed = async (id: string) => {
    await feature.committed(id);
    await settle();
  };
  const begin = async (id: string) => {
    live.set(id, { ...live.get(id), state: 'starting' });
    await changed(id);
  };
  const parts = async (id: string) => {
    const subject = { ferret: id, harness: 'claude-code', folder: `/w/${id}` } as never;
    const attempt = await feature.launch.preparing?.(subject);
    let given = new Set<string>();
    if (signedIn) {
      const url = await feature.launch.endpoint({
        server: 'linear',
        url: URL_A,
        access: 'ACCESS' as never,
        ferret: id,
        attempt,
      } as never);
      if (url !== undefined) given = new Set(['linear']);
    }
    feature.launch.launched?.(id, given, attempt);
    return given.has('linear');
  };
  const up = async (id: string) => {
    live.set(id, { state: 'working', handle: `%${id}${++n}`, at: new Date(clock.nowMs() + 1).toISOString() });
    await changed(id);
  };
  const sweeps = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      await clock.advance(MCP_WRAPPER_SWEEP_MS);
      await jobs[0]?.run({});
      await settle();
    }
  };
  return {
    feature,
    live,
    events,
    clock,
    hooks,
    begin,
    parts,
    up,
    sweeps,
    sign: (on: boolean) => {
      signedIn = on;
    },
  };
}

const named = (events: readonly { ferrets: string[] }[]): string[] => events.flatMap(event => event.ferrets);

describe('McpFerretsBehind names only ferrets that are proved behind', () => {
  it('should not name a ferret that starts with the server while another one starts at the same time', async () => {
    const w = world();
    await w.begin('a');
    await w.begin('b');
    should(await w.parts('a')).be.true();
    should(await w.parts('b')).be.true();
    await w.up('a');
    await w.up('b');
    await w.sweeps(5);
    should(named(w.events)).eql([]);
  });

  it('should not name a ferret that starts one after the other', async () => {
    const w = world();
    for (const id of ['a', 'b']) {
      await w.begin(id);
      await w.parts(id);
      await w.up(id);
    }
    should(named(w.events)).eql([]);
  });

  it('should not name a ferret given the server when a sign-in finishes while it still starts', async () => {
    const w = world();
    await w.begin('a');
    should(await w.parts('a')).be.true();
    w.feature.signInFinished('linear');
    await settle();
    await w.up('a');
    await w.sweeps(1);
    should(named(w.events)).eql([]);
  });

  it('should name a relaunch prepared without the server once the sign-in finishes, and again after it commits', async () => {
    const w = world();
    w.sign(false);
    await w.begin('a');
    await w.parts('a');
    await w.up('a');
    await w.clock.advance(1000);
    should(await w.parts('a')).be.false();
    w.sign(true);
    w.feature.signInFinished('linear');
    await settle();
    should(named(w.events)).eql(['a']);
    const before = w.events.length;
    await w.begin('a');
    await w.up('a');
    await w.sweeps(1);
    // the relaunch committed without the server, so it is named again after the commit
    should(named(w.events.slice(before))).containEql('a');
  });

  it('should not name a ferret that relaunched while the bindings were read', async () => {
    const w = world();
    w.sign(false);
    await w.begin('a');
    await w.parts('a');
    await w.up('a');
    w.sign(true);
    // the ferret relaunches (with the server) while the announcement reads its bindings
    w.hooks.wrappedBy = async id => {
      w.hooks.wrappedBy = undefined;
      w.live.set(id, { state: 'working', handle: '%relaunched', at: new Date(w.clock.nowMs() + 5).toISOString() });
    };
    w.feature.signInFinished('linear');
    await settle();
    should(named(w.events)).eql([]);
  });

  it('should stop announcing a server for a ferret whose launch can never be proved', async () => {
    const w = world();
    // running, but no runner handle and no launch record: it never gets a launch id
    w.live.set('a', { state: 'working' });
    w.feature.signInFinished('linear');
    await settle();
    const after = w.hooks.reads;
    should(after).be.above(0);
    await w.sweeps(3);
    should(w.hooks.reads).equal(after);
    should(named(w.events)).eql([]);
  });

  it('should not name a ferret that holds the server when its commit hook was lost: the sweep promotes before it announces', async () => {
    const w = world();
    await w.begin('a');
    should(await w.parts('a')).be.true();
    // a sign-in finishes while it starts: the server stays pending
    w.feature.signInFinished('linear');
    await settle();
    // it comes up, but the commit hook never ran (nothing calls committed)
    w.live.set('a', { state: 'working', handle: '%a-up', at: new Date(w.clock.nowMs() + 1).toISOString() });
    await w.sweeps(5);
    should(named(w.events)).eql([]);
  });

  it('should keep the server pending when a ferret relaunched during the read, and name it once the launch is stable', async () => {
    const w = world();
    w.sign(false);
    await w.begin('a');
    await w.parts('a');
    await w.up('a');
    w.sign(true);
    // it relaunches WITHOUT the server while the announcement reads its bindings: that read says nothing about the new launch
    w.hooks.wrappedBy = async id => {
      w.hooks.wrappedBy = undefined;
      w.live.set(id, { state: 'working', handle: '%relaunched', at: new Date(w.clock.nowMs() + 5).toISOString() });
    };
    w.feature.signInFinished('linear');
    await settle();
    should(named(w.events)).eql([]);
    await w.sweeps(1);
    should(named(w.events)).eql(['a']);
  });
});
