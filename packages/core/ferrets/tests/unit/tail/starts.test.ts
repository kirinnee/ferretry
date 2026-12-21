import { describe, expect, test } from 'bun:test';
import {
  createStarts,
  type FolderNow,
  HOST_FERRETS_MAX,
  type HostRunner,
  type LaunchEntry,
  type StartPorts,
} from '../../../tail/lib/starts.ts';

const request = (more: Record<string, unknown> = {}) => ({
  ferretId: 'f1',
  launch: 1,
  ledger: 'ledger-1',
  harness: 'claude-code',
  login: 'host',
  folder: 'work',
  mode: 'interactive',
  instructions: 'Be brief.',
  conversation: { kind: 'new', id: '0f0e3b4a-1111-4222-8333-944445555666' },
  ...more,
});
const WORK: FolderNow = { path: '/srv/work', identity: '1:2:3', harness: ['claude-code'], auto: false };

/** A machine played: its ledger, its consent, its sign-in and its runner, with everything done written down in order. */
function machine(options: { runner?: boolean; folder?: () => FolderNow; signedIn?: boolean } = {}) {
  const did: string[] = [];
  const held: Record<string, LaunchEntry> = {};
  const running = new Set<string>();
  const state = {
    startFails: undefined as string | undefined,
    forgotten: {} as Record<string, number>,
    startThrows: false,
    stuck: false,
    folder: options.folder ?? (() => WORK),
    hold: undefined as Promise<void> | undefined,
    now: 1_000_000,
    reads: 0,
    prompt: undefined as LaunchEntry['prompt'],
    cannotTell: false,
    putFails: undefined as LaunchEntry['state'] | undefined,
  };
  const runner: HostRunner = {
    start: async (asked, folder) => {
      did.push(`start ${asked.ferretId} in ${folder.name}`);
      await state.hold;
      if (state.startThrows) throw new Error('env: SECRET=1');
      if (state.startFails !== undefined) return { failed: state.startFails };
      running.add(asked.ferretId);
      return state.prompt === undefined ? {} : { prompt: state.prompt };
    },
    stop: async (ferret, how) => {
      did.push(`stop ${ferret} ${how}`);
      if (state.stuck) return false;
      running.delete(ferret);
      return true;
    },
    alive: async ferret => (state.cannotTell ? undefined : running.has(ferret)),
  };
  const ports: StartPorts = {
    ledger: {
      id: async () => 'ledger-1',
      // As the real one: in the order written, a ferret written again last.
      all: async () => {
        state.reads += 1;
        return new Map(Object.entries(held));
      },
      live: async () =>
        new Map(Object.entries(held).filter(([, entry]) => entry.state === 'starting' || entry.state === 'running')),
      forgotten: async ferret => state.forgotten[ferret],
      put: async (ferret, entry) => {
        if (state.putFails === entry.state) throw new Error('disk full');
        did.push(`ledger ${ferret} ${entry.state}`);
        delete held[ferret];
        held[ferret] = entry;
      },
    },
    folder: async () => state.folder(),
    signedIn: async () => options.signedIn ?? true,
    ...(options.runner === false ? {} : { runner }),
    digest: text => String(Bun.hash(text)),
    nowMs: () => state.now,
    say: line => void did.push(`say ${line}`),
  };
  return { starts: createStarts(ports), did, held, running, state, ports };
}

const HOSTILE = [
  '--dangerously-skip-permissions',
  '-c x=y',
  'work\n--dangerously-skip-permissions',
  'x'.repeat(4 * 1024 * 1024),
  'a b',
  '',
];

describe('what a daemon may ask a linked machine to start', () => {
  test.each(['ferretId', 'harness', 'login', 'folder', 'model', 'effort', 'mode'])(
    'refuses a %s that could be read as an argument, broken across lines or far too long',
    async field => {
      const { starts, did } = machine();
      for (const value of HOSTILE)
        expect(await starts.start(request({ [field]: value }))).toEqual({ answer: 'refused', reason: 'bad request' });
      expect(did).toEqual([]);
    },
  );

  test.each([
    { conversation: { kind: 'new', id: '--resume' } },
    { conversation: { kind: 'new', id: 'conv-1' } },
    { conversation: { kind: 'other', id: '0f0e3b4a-1111-4222-8333-944445555666' } },
    { instructions: 'x'.repeat(4 * 1024 * 1024) },
    { prompt: 'x'.repeat(4 * 1024 * 1024) },
    { prompt: 'a\0b' },
    { launch: 0 },
    { launch: 1.5 },
    { argv: ['sh'] },
    { env: { A: '1' } },
    { path: '/etc' },
  ])('refuses %# without touching anything', async more => {
    const { starts, did } = machine();
    expect(await starts.start(request(more))).toEqual({ answer: 'refused', reason: 'bad request' });
    expect(did).toEqual([]);
  });

  test('takes instructions and a prompt that look like options: they are text, never arguments', async () => {
    const { starts } = machine();
    expect(
      await starts.start(
        request({
          instructions: '--dangerously\n-c x=y',
          prompt: '--help',
          model: 'claude-opus-4-8[1m]',
          effort: 'high',
        }),
      ),
    ).toEqual({ answer: 'running' });
  });
});

describe('what has to be true before anything starts', () => {
  test('with no runner nothing starts, even when this machine allows it, and nothing is written', async () => {
    const { starts, did } = machine({ runner: false });
    expect(await starts.start(request())).toEqual({ answer: 'not-available' });
    expect(did).toEqual([]);
  });

  test.each([
    [{ refused: 'no folder named work is allowed' }, {}, 'no folder named work is allowed'],
    [{ ...WORK, harness: ['codex'] }, {}, 'work is not allowed for claude-code'],
    [WORK, { mode: 'auto' }, 'work is not allowed for auto ferrets'],
  ] as const)('refuses what consent does not cover (%#)', async (folder, more, why) => {
    const { starts, did } = machine({ folder: () => folder });
    const answer = await starts.start(request(more));
    expect(answer).toMatchObject({ answer: 'refused' });
    expect('reason' in answer && answer.reason).toContain(why);
    expect(did).toEqual([]);
  });

  test('takes an auto ferret where auto was allowed', async () => {
    const { starts } = machine({ folder: () => ({ ...WORK, auto: true }) });
    expect(await starts.start(request({ mode: 'auto' }))).toEqual({ answer: 'running' });
  });

  test('refuses where the machine is not signed in', async () => {
    const { starts, did } = machine({ signedIn: false });
    expect(await starts.start(request())).toEqual({
      answer: 'refused',
      reason: 'this machine is not signed in to claude-code',
    });
    expect(did).toEqual([]);
  });

  test(`runs ${HOST_FERRETS_MAX} and no more, however they arrive`, async () => {
    const { starts, running } = machine();
    const answers = await Promise.all(
      Array.from({ length: HOST_FERRETS_MAX + 3 }, async (_, at) => starts.start(request({ ferretId: `f${at}` }))),
    );
    expect(answers.filter(answer => answer.answer === 'running')).toHaveLength(HOST_FERRETS_MAX);
    expect(running.size).toBe(HOST_FERRETS_MAX);
  });

  test('looks again just before the runner: a folder swapped or taken back meanwhile starts nothing', async () => {
    for (const [second, why] of [
      [{ ...WORK, identity: '1:9:9' }, 'another folder is at work now'],
      [{ refused: 'work was taken back' }, 'work was taken back'],
    ] as const) {
      const looks: FolderNow[] = [WORK, second];
      const { starts, did, held } = machine({ folder: () => looks.shift() as FolderNow });
      expect(await starts.start(request())).toEqual({ answer: 'refused', reason: why });
      expect(did.filter(line => line.startsWith('start '))).toEqual([]);
      expect(held.f1?.state).toBe('failed');
    }
  });
});

describe('a start and a stop are bound to the ledger and the launch the daemon meant', () => {
  test('a start sent to another ledger than the daemon last read is refused, and nothing is written or run', async () => {
    const { starts, did } = machine();
    expect(await starts.start(request({ ledger: 'ledger-0' }))).toEqual({
      answer: 'refused',
      reason: 'this machine’s records are not the ones the daemon last read (they were replaced): nothing was started',
    });
    expect(did).toEqual([]);
  });

  test('a start with no ledger named is not a start', async () => {
    const { starts, did } = machine();
    const { ledger: _none, ...bare } = request();
    expect(await starts.start(bare)).toEqual({ answer: 'refused', reason: 'bad request' });
    expect(did).toEqual([]);
  });

  test('a stop for another ledger or another launch stops nothing', async () => {
    const { starts, running } = machine();
    await starts.start(request({ launch: 2 }));
    const refused = (reason: string) => ({ answer: 'refused' as const, reason });
    expect(await starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-0', launch: 2 })).toEqual(
      refused('this machine’s records are not the ones the daemon last read (they were replaced): nothing was stopped'),
    );
    expect(await starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 1 })).toEqual(
      refused('that is not the launch of this ferret that runs here: nothing was stopped'),
    );
    expect(running.has('f1')).toBe(true);
    expect(await starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 2 })).toEqual({
      answer: 'done',
    });
    expect(running.has('f1')).toBe(false);
  });

  test('a stop with no ledger and no launch named is not a stop', async () => {
    const { starts } = machine();
    expect(await starts.stop({ ferretId: 'f1', how: 'now' })).toEqual({ answer: 'refused', reason: 'bad request' });
  });
});

describe('a start happens once', () => {
  test('is on disk before anything can run', async () => {
    const { starts, did } = machine();
    await starts.start(request());
    expect(did).toEqual([
      'ledger f1 starting',
      'start f1 in work',
      'ledger f1 running',
      'say started: ferret f1 in work',
    ]);
  });

  test('asked again, twice at once or after it ran, answers and starts nothing more', async () => {
    const { starts, did } = machine();
    const both = await Promise.all([starts.start(request()), starts.start(request())]);
    expect(both).toEqual([{ answer: 'running' }, { answer: 'running' }]);
    expect(did.filter(line => line.startsWith('start '))).toHaveLength(1);
  });

  test('the same number with another body is refused, never answered with the recorded start', async () => {
    const { starts } = machine();
    await starts.start(request());
    expect(await starts.start(request({ prompt: 'something else' }))).toEqual({
      answer: 'refused',
      reason: 'this launch number was used for another start',
    });
  });

  test('refuses an older number, and a newer one while the ferret runs; after a stop a newer one starts', async () => {
    const { starts } = machine();
    await starts.start(request({ launch: 2 }));
    expect(await starts.start(request({ launch: 1 }))).toEqual({
      answer: 'refused',
      reason: 'a later start of this ferret was already asked',
    });
    expect(await starts.start(request({ launch: 3 }))).toEqual({
      answer: 'refused',
      reason: 'this ferret still runs here: stop it first',
    });
    await starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 2 });
    expect(await starts.start(request({ launch: 2 }))).toEqual({ answer: 'stopped' });
    expect(await starts.start(request({ launch: 3 }))).toEqual({ answer: 'running' });
  });

  test('a start whose ended launch was pruned from the ledger is not made again, whatever its body', async () => {
    const { starts, did, state } = machine();
    // The ledger no longer holds f1, but remembers that it was asked for launch 2.
    state.forgotten['f1'] = 2;
    for (const launch of [1, 2])
      for (const more of [{}, { prompt: 'something else' }])
        expect(await starts.start(request({ launch, ...more }))).toEqual({
          answer: 'refused',
          reason: 'that start was asked before and has ended here; it is not made again',
        });
    expect(did).toEqual([]);
    expect(await starts.start(request({ launch: 3 }))).toEqual({ answer: 'running' });
    expect(did).toContain('start f1 in work');
  });

  test("a failed start is remembered as failed, with the runner's sentence", async () => {
    const { starts, state, held } = machine();
    state.startFails = 'no tmux';
    expect(await starts.start(request())).toEqual({ answer: 'refused', reason: 'no tmux' });
    expect(await starts.start(request())).toEqual({ answer: 'refused', reason: 'no tmux' });
    expect(held.f1?.state).toBe('failed');
  });

  test('a runner that cannot tell is unknown, stays in starting, and its error is never repeated', async () => {
    const { starts, state, held, did } = machine();
    state.startThrows = true;
    expect(await starts.start(request())).toEqual({ answer: 'unknown' });
    expect(await starts.start(request())).toEqual({ answer: 'unknown' });
    expect(held.f1?.state).toBe('starting');
    expect(did.join('\n')).not.toContain('SECRET');
    expect(did.filter(line => line.startsWith('stop '))).toEqual([]);
  });

  test('records a ferret that ended by itself once what is left of it is gone, and frees its place', async () => {
    const { starts, held, running, state, did } = machine();
    await starts.start(request());
    await starts.start(request({ ferretId: 'f2' }));
    await starts.settle();
    expect(held.f1?.state).toBe('running');

    running.delete('f1');
    state.stuck = true;
    await starts.settle();
    expect(held.f1?.state).toBe('running');

    state.stuck = false;
    await starts.settle();
    expect([held.f1?.state, held.f2?.state]).toEqual(['stopped', 'running']);
    expect(did.filter(line => line === 'say ended: ferret f1')).toHaveLength(1);
    expect(did).toContain('stop f1 now');
  });

  test('changes nothing while the machine cannot tell', async () => {
    const { starts, held, running, state } = machine();
    await starts.start(request());
    running.delete('f1');
    state.cannotTell = true;
    await starts.settle();
    await starts.reconcile();
    expect(held.f1?.state).toBe('running');
  });

  test.each([
    ['it runs after all', true, 'running', { answer: 'running', prompt: 'unknown' }],
    ['it never came up', false, 'failed', { answer: 'refused', reason: 'it never came up' }],
  ] as const)('settles a start that could not be told: %s', async (_name, runs, kept, answer) => {
    const { starts, held, running, state } = machine();
    state.startThrows = true;
    expect(await starts.start(request())).toEqual({ answer: 'unknown' });
    if (runs) running.add('f1');
    state.cannotTell = true;
    await starts.settle();
    expect(held.f1?.state).toBe('starting');
    state.cannotTell = false;
    await starts.settle();
    expect(held.f1?.state).toBe(kept);
    expect(await starts.start(request())).toEqual(answer);
  });

  test('never says "not typed" of a start it only saw later: the prompt may have gone in', async () => {
    const { starts, held, state } = machine();
    // The runner typed the prompt, and then the record of it could not be written.
    state.putFails = 'running';
    expect(await starts.start(request({ prompt: 'hello' }))).toEqual({ answer: 'unknown' });
    state.putFails = undefined;
    await starts.settle();
    expect(held.f1?.state).toBe('running');
    expect(await starts.start(request({ prompt: 'hello' }))).toEqual({ answer: 'running', prompt: 'unknown' });
  });

  test.each([
    ['not-typed', 'its first prompt NOT typed'],
    ['unknown', 'may or may not have been typed'],
  ] as const)('keeps a first prompt that is %s, and answers it again when asked again', async (prompt, words) => {
    const { starts, state, held, did } = machine();
    state.prompt = prompt;
    expect(await starts.start(request())).toEqual({ answer: 'running', prompt });
    expect(await starts.start(request())).toEqual({ answer: 'running', prompt });
    expect(held.f1?.prompt).toBe(prompt);
    expect(did.join('\n')).toContain(words);
  });

  test('a failed start whose pane will not end stays unknown', async () => {
    const { starts, state } = machine();
    state.startFails = 'no tmux';
    state.stuck = true;
    expect(await starts.start(request())).toEqual({ answer: 'unknown' });
    expect(await starts.start(request())).toEqual({ answer: 'unknown' });
  });

  test.each(['running', 'failed'] as const)(
    'once `starting` is on disk, a ledger that cannot write `%s` answers unknown, never refused',
    async state_ => {
      const { starts, state } = machine();
      state.putFails = state_;
      if (state_ === 'failed') state.startFails = 'no tmux';
      expect(await starts.start(request())).toEqual({ answer: 'unknown' });
    },
  );
});

describe('stopping', () => {
  test('needs no consent, and takes only a ferret this machine started', async () => {
    const { starts, state, did } = machine();
    await starts.start(request());
    state.folder = () => ({ refused: 'taken back' });
    expect(await starts.stop({ ferretId: 'f1', how: 'polite', ledger: 'ledger-1', launch: 1 })).toEqual({
      answer: 'done',
    });
    expect(await starts.stop({ ferretId: 'f1', how: 'polite', ledger: 'ledger-1', launch: 1 })).toEqual({
      answer: 'done',
    });
    expect(await starts.stop({ ferretId: 'other', how: 'now', ledger: 'ledger-1', launch: 1 })).toEqual({
      answer: 'refused',
      reason: 'this machine did not start that ferret',
    });
    expect(await starts.stop({ ferretId: '-x y' })).toEqual({ answer: 'refused', reason: 'bad request' });
    expect(did.filter(line => line.startsWith('stop '))).toEqual(['stop f1 polite']);
  });

  test('waits for a start in flight, then stops it', async () => {
    const { starts, state, did, running } = machine();
    let release: () => void = () => undefined;
    state.hold = new Promise<void>(resolve => (release = resolve));
    const starting = starts.start(request());
    const stopping = starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 1 });
    await new Promise(resolve => setTimeout(resolve, 2));
    expect(did.some(line => line.startsWith('stop '))).toBe(false);
    release();
    expect(await Promise.all([starting, stopping])).toEqual([{ answer: 'running' }, { answer: 'done' }]);
    expect(running.size).toBe(0);
  });

  test('says so when a pane will not end, and records nothing', async () => {
    const { starts, state, held } = machine();
    await starts.start(request());
    state.stuck = true;
    expect(await starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 1 })).toMatchObject({
      answer: 'refused',
    });
    expect(held.f1?.state).toBe('running');
  });

  test('a host that cannot run ferrets says so for one it holds', async () => {
    const world = machine({ runner: false });
    world.held.f1 = { launch: 1, digest: 'd', state: 'running', folder: 'work' };
    expect(await world.starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 1 })).toMatchObject({
      answer: 'refused',
    });
  });

  test('stops every ferret of the folders taken back, or all of them, and says which would not end', async () => {
    const { starts, state, running, did } = machine();
    await starts.start(request());
    await starts.start(request({ ferretId: 'f2', folder: 'other' }));
    await starts.stopAll(['work'], 'work was taken back');
    expect([...running]).toEqual(['f2']);
    state.stuck = true;
    await starts.stopAll(undefined, 'the daemon revoked this machine');
    expect(did.at(-1)).toContain('ferret f2 was NOT stopped');
    state.stuck = false;
    await starts.stopAll(undefined, 'the daemon revoked this machine');
    await starts.stopAll(undefined, 'again');
    expect(running.size).toBe(0);
  });
});

describe('after the host restarts', () => {
  test('nothing is started again: a half-made start is taken down, a gone pane is stopped', async () => {
    const world = machine();
    await world.starts.start(request({ ferretId: 'alive' }));
    world.held.half = { launch: 1, digest: 'd', state: 'starting', folder: 'work' };
    world.held.gone = { launch: 1, digest: 'd', state: 'running', folder: 'work' };
    world.held.old = { launch: 1, digest: 'd', state: 'stopped', folder: 'work' };

    await createStarts(world.ports).reconcile();

    expect(world.held.half).toMatchObject({ state: 'failed', sentence: 'the host restarted during the start' });
    expect(world.held.gone?.state).toBe('stopped');
    expect(world.held.alive?.state).toBe('running');
    expect(world.did.filter(line => line.startsWith('start '))).toHaveLength(1);
    expect((await world.starts.held()).launches).toContainEqual({ ferretId: 'half', launch: 1, state: 'failed' });
  });

  test('a half-made start whose pane will not end stays as it was, and one with no runner is failed', async () => {
    const world = machine();
    world.held.half = { launch: 1, digest: 'd', state: 'starting', folder: 'work' };
    world.state.stuck = true;
    await world.starts.reconcile();
    expect(world.held.half?.state).toBe('starting');

    const without = machine({ runner: false });
    without.held.half = { launch: 1, digest: 'd', state: 'starting', folder: 'work' };
    without.held.kept = { launch: 1, digest: 'd', state: 'running', folder: 'work' };
    await without.starts.reconcile();
    expect(without.held.half?.state).toBe('failed');
    expect(without.held.kept?.state).toBe('running');
  });
});

describe('what the daemon is told this machine holds', () => {
  test('every live launch, and only the newest 200 ended ones', async () => {
    const world = machine();
    world.held.live = { launch: 1, digest: 'd', state: 'running', folder: 'work' };
    for (let at = 0; at < 205; at += 1)
      world.held[`ended-${at}`] = { launch: 1, digest: 'd', state: 'stopped', folder: 'work' };
    const told = (await world.starts.held()).launches.map(entry => entry.ferretId);
    expect(told).toHaveLength(201);
    expect(told).toContain('live');
    expect(told).not.toContain('ended-4');
    expect(told).toContain('ended-5');
    expect(told).toContain('ended-204');
  });
});

describe('what the daemon is told of a start still on its way', () => {
  test('a start that arrived and is not in the ledger yet is listed, so it is never read as absent', async () => {
    const world = machine();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const folder = world.ports.folder;
    const starts = createStarts({
      ...world.ports,
      folder: async name => {
        await waiting;
        return await folder(name);
      },
    });
    const asked = starts.start(request());
    expect(await starts.held()).toEqual({
      ledger: 'ledger-1',
      launches: [{ ferretId: 'f1', launch: 1, state: 'starting' }],
    });
    release();
    await asked;
    expect((await starts.held()).launches).toEqual([{ ferretId: 'f1', launch: 1, state: 'running' }]);
  });

  test('a newer launch on its way replaces the ended one it follows, and a refused one leaves the list as it was', async () => {
    const world = machine();
    world.held.f1 = { launch: 1, digest: 'd', state: 'stopped', folder: 'work' };
    const asked = world.starts.start(request({ launch: 2, folder: 'gone', harness: 'codex' }));
    expect((await world.starts.held()).launches).toEqual([{ ferretId: 'f1', launch: 2, state: 'starting' }]);
    expect((await asked).answer).toBe('refused');
    expect((await world.starts.held()).launches).toEqual([{ ferretId: 'f1', launch: 1, state: 'stopped' }]);
  });

  test('what became of a first message is told with the launch', async () => {
    const world = machine();
    world.state.prompt = 'not-typed';
    await world.starts.start(request());
    expect((await world.starts.held()).launches).toEqual([
      { ferretId: 'f1', launch: 1, state: 'running', prompt: 'not-typed' },
    ]);
  });
});

describe('what is to be stopped, asked each second', () => {
  const lines = (did: string[], part: string) => did.filter(line => line.includes(part)).length;

  test('a pane that will not end is said once, and after 30 s is ended outright', async () => {
    const { starts, state, did, running } = machine();
    await starts.start(request());
    state.stuck = true;
    for (let second = 0; second < 40; second += 1) {
      await starts.stopAll(undefined, 'revoked');
      state.now += 1_000;
    }
    expect(lines(did, 'stopping ferret f1')).toBe(1);
    expect(lines(did, 'f1 was NOT stopped')).toBe(1);
    expect(lines(did, 'stop f1 polite')).toBe(30);
    expect(lines(did, 'stop f1 now')).toBe(10);
    state.stuck = false;
    await starts.stopAll(undefined, 'revoked');
    expect(running.size).toBe(0);
  });

  test('a stop that fails after the ferret started again is said again, and starts politely', async () => {
    const { starts, state, did } = machine();
    await starts.start(request());
    state.stuck = true;
    await starts.stopAll(undefined, 'revoked');
    state.now += 60_000;
    state.stuck = false;
    await starts.stopAll(undefined, 'revoked');
    await starts.start(request({ launch: 2 }));
    state.stuck = true;
    await starts.stopAll(undefined, 'revoked');
    expect(did.filter(line => line.startsWith('stop ')).at(-1)).toBe('stop f1 polite');
    expect(lines(did, 'f1 was NOT stopped')).toBe(2);
  });

  test('with nothing running, the ledger is read once and not again until something starts', async () => {
    const { starts, state } = machine();
    await starts.stopAll(['work'], 'taken back');
    const read = state.reads;
    await starts.stopAll(['work'], 'taken back');
    await starts.stopAll(undefined, 'revoked');
    expect(state.reads).toBe(read);
    await starts.start(request());
    await starts.stopAll(['work'], 'taken back');
    expect(state.reads).toBeGreaterThan(read);
  });
});

describe('one ferret, one thing at a time', () => {
  test('a restart settles only the launch it saw: a newer one started meanwhile is left alone', async () => {
    const world = machine();
    world.held.f1 = { launch: 1, digest: 'd', state: 'starting', folder: 'work' };
    const stopped = world.starts.stop({ ferretId: 'f1', how: 'now', ledger: 'ledger-1', launch: 1 });
    const again = world.starts.start(request({ launch: 2 }));
    const settled = world.starts.reconcile();
    expect(await Promise.all([stopped, again, settled])).toEqual([
      { answer: 'done' },
      { answer: 'running' },
      undefined,
    ]);
    expect(world.held.f1).toMatchObject({ launch: 2, state: 'running' });
    expect(world.running.has('f1')).toBe(true);
  });

  test('a ledger that fails once fails that act and not the next', async () => {
    const world = machine();
    const put = world.ports.ledger.put;
    let fails = 1;
    const starts = createStarts({
      ...world.ports,
      ledger: {
        id: world.ports.ledger.id,
        all: world.ports.ledger.all,
        live: world.ports.ledger.live,
        forgotten: world.ports.ledger.forgotten,
        put: async (ferret, entry) => {
          if (fails-- > 0) throw new Error('disk full');
          await put(ferret, entry);
        },
      },
    });
    await expect(starts.start(request())).rejects.toThrow('disk full');
    expect(await starts.start(request())).toEqual({ answer: 'running' });
    expect(world.did.filter(line => line.startsWith('start '))).toHaveLength(1);
  });
});
