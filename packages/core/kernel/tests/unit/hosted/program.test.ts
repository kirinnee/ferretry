import { describe, expect, test } from 'bun:test';
import { BUS_ERROR_SENTENCES } from '../../../contract/bus/index.ts';
import type {
  BusRequestId,
  HostedProgram,
  HostedProgramContext,
  HostedProgramFactory,
} from '../../../contract/bus/index.ts';
import { runHostedChild } from '../../../host/hosted/lib/child.ts';
import { HOSTED_ENVIRONMENT } from '../../../host/hosted/lib/launch.ts';
import { PROGRAM_ENVIRONMENT_PREFIX, programEnvironment, programFor } from '../../../host/hosted/lib/program.ts';
import { HostedSupervisor, type SupervisorOptions } from '../../../host/hosted/lib/supervisor.ts';
import { BUILD, clockAt, FakeSpawn, INSTANCE, OWNER, planFor, settle, TAILS } from './rig.ts';

const word = 'tails';

function factory(over: Partial<HostedProgram> = {}, refuse?: string) {
  const seen: { context?: HostedProgramContext; started: number; stopped: number } = { started: 0, stopped: 0 };
  const program: HostedProgramFactory = {
    word,
    build: async context => {
      seen.context = context;
      if (refuse !== undefined) return { refused: refuse };
      return {
        methods: { echo: { effect: 'none' } },
        handlers: { echo: async body => ({ ok: true, value: body }) },
        start: () => {
          seen.started += 1;
        },
        stop: async () => {
          seen.stopped += 1;
        },
        ...over,
      };
    },
  };
  return { program, seen };
}

function rig(
  program: HostedProgramFactory | undefined,
  said: string[] = [],
  granted = false,
  extra: Partial<SupervisorOptions> = {},
) {
  const clock = clockAt();
  const exits: number[] = [];
  const spawn = new FakeSpawn(started => {
    void runHostedChild({
      identity: started.plan.env[HOSTED_ENVIRONMENT],
      link: started.link,
      clock: clockAt(),
      say: line => said.push(line),
      ...(program === undefined ? {} : { program }),
      halves: [],
      environment: { STATE: '/s' },
    }).then(code => {
      exits.push(code);
      started.exit(code);
    });
  }, false);
  const supervisor = new HostedSupervisor({
    kind: TAILS,
    owner: OWNER,
    instance: INSTANCE,
    build: BUILD,
    clock,
    spawn,
    planFor,
    declaration: () => (granted ? { hostMethods: ['config.read'] } : {}),
    methods: { 'config.read': { effect: 'none' } },
    handlers: { 'config.read': async body => ({ ok: true, value: { read: body } as never }) },
    ...extra,
  });
  return { clock, spawn, supervisor, exits };
}

describe('a hosted process that runs a program', () => {
  test('answers the program methods over the bus, starts it once ready, and gets the context the daemon gave', async () => {
    const { program, seen } = factory();
    const { supervisor } = rig(program);
    await supervisor.start();
    await settle();
    const reply = await supervisor
      .peer({ caller: OWNER, principal: { kind: 'owner' } })
      .call('1' as BusRequestId, 'echo' as never, 'hello' as never);
    expect(reply).toEqual({ ok: true, value: 'hello' });
    expect(seen.started).toBe(1);
    expect(seen.context?.environment).toEqual({ STATE: '/s' });
    expect(seen.context?.identity.kind).toBe(TAILS.kind);
    await supervisor.stop();
  });

  test('serves streams and lanes the program names; a program with none still runs', async () => {
    const { program } = factory({ sources: {}, lanes: { default: 2 } });
    const { supervisor } = rig(program);
    await supervisor.start();
    await settle();
    expect(supervisor.status().state).toBe('up');
    await supervisor.stop();
  });

  test('stops the program before it says it is done, and a program that fails to stop changes nothing', async () => {
    const quiet = factory();
    const first = rig(quiet.program);
    await first.supervisor.start();
    await settle();
    await first.supervisor.stop();
    await settle();
    expect(quiet.seen.stopped).toBe(1);
    expect(first.exits).toHaveLength(1);
    const failing = factory({
      stop: () => Promise.reject(new Error('disk')),
    });
    const second = rig(failing.program);
    await second.supervisor.start();
    await settle();
    await second.supervisor.stop();
    await settle();
    expect(second.exits).toHaveLength(1);
  });

  test('a program that cannot be built says why and the process is not started', async () => {
    const said: string[] = [];
    const refusing = factory({}, 'the state folder is not named');
    const { supervisor, exits } = rig(refusing.program, said);
    await supervisor.start();
    await settle();
    expect(said).toEqual(['the state folder is not named']);
    expect(exits).toEqual([64]);
  });

  test('without a program it holds still, as before: every request is unknown', async () => {
    const { supervisor } = rig(undefined);
    await supervisor.start();
    await settle();
    const reply = await supervisor
      .peer({ caller: OWNER, principal: { kind: 'owner' } })
      .call('1' as BusRequestId, 'echo' as never, 'x' as never);
    expect(reply.ok).toBe(false);
    await supervisor.stop();
  });
});

describe('what a program can reach from inside the process', () => {
  test('host() calls a method the owner was granted and announce() reaches the daemon; before the bus is up they say closed and drop', async () => {
    const seen: { early?: unknown; late?: unknown } = {};
    const events: unknown[] = [];
    const reaching = factory({
      start: () => undefined,
    });
    const built = reaching.program.build;
    const program: HostedProgramFactory = {
      word,
      build: async context => {
        seen.early = await context.host('h1' as BusRequestId, 'config.read', { key: 'x' } as never);
        context.announce('tails.registers', 'too early');
        const made = await built(context);
        if ('refused' in made) return made;
        return {
          ...made,
          methods: { ...made.methods, ping: { effect: 'none' } },
          handlers: {
            ...made.handlers,
            ping: async () => {
              seen.late = await context.host('h2' as BusRequestId, 'config.read', { key: 'k' } as never);
              context.announce('tails.registers', { ferretId: 'oak', registers: 'r' });
              return { ok: true, value: null };
            },
          },
        };
      },
    };
    const { supervisor } = rig(program, [], true);
    await supervisor.start();
    await settle();
    const peer = supervisor.peer({ caller: OWNER, principal: { kind: 'owner' } });
    peer.onEvent('tails.registers' as never, body => events.push(body));
    await peer.call('p1' as BusRequestId, 'ping' as never, null as never);
    await settle();
    expect(seen.early).toEqual({ ok: false, error: { code: 'closed', sentence: BUS_ERROR_SENTENCES.closed } });
    expect(seen.late).toEqual({ ok: true, value: { read: { key: 'k' } } });
    expect(events).toEqual([{ ferretId: 'oak', registers: 'r' }]);
    await supervisor.stop();
  });
});

describe('picking the program and its environment', () => {
  test('a word picks its program, an unknown or missing word picks none', () => {
    const { program } = factory();
    expect(programFor([program], word)).toBe(program);
    expect(programFor([program], 'work')).toBeUndefined();
    expect(programFor([program], undefined)).toBeUndefined();
  });

  test('only the prefixed names reach the program, without the prefix; the identity variable and empty names do not', () => {
    expect(
      programEnvironment({
        [HOSTED_ENVIRONMENT]: '{}',
        [`${PROGRAM_ENVIRONMENT_PREFIX}STATE`]: '/s',
        [PROGRAM_ENVIRONMENT_PREFIX]: 'x',
        [`${PROGRAM_ENVIRONMENT_PREFIX}UNSET`]: undefined,
        HOME: '/h',
      }),
    ).toEqual({ STATE: '/s' });
  });
});

describe('the order of a start and of a stop (review round 1)', () => {
  test('a stop waits for the program to save what it holds: the process ends only after its stop has ended, once', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const counts = { stopping: 0, stopped: 0 };
    const { program } = factory({
      stop: async () => {
        counts.stopping += 1;
        await gate;
        counts.stopped += 1;
      },
    });
    const { supervisor, exits } = rig(program);
    await supervisor.start();
    await settle();
    let ended = false;
    const stopping = supervisor.stop().then(() => {
      ended = true;
    });
    await settle(12);
    expect(counts).toEqual({ stopping: 1, stopped: 0 });
    expect(ended).toBe(false);
    expect(exits).toEqual([]);
    release();
    await stopping;
    await settle();
    expect(counts).toEqual({ stopping: 1, stopped: 1 });
    expect(exits).toHaveLength(1);
  });

  test('a request made from the up notice reaches the process: up is told after the welcome', async () => {
    const answers: unknown[] = [];
    const { program } = factory();
    let supervisor: HostedSupervisor | undefined;
    const made = rig(program, [], false, {
      onState: state => {
        if (state === 'up')
          void supervisor
            ?.peer({ caller: OWNER, principal: { kind: 'owner' } })
            .call('up1' as BusRequestId, 'echo' as never, 'hi' as never)
            .then(answer => answers.push(answer));
      },
    });
    supervisor = made.supervisor;
    await supervisor.start();
    await settle(12);
    expect(answers).toEqual([{ ok: true, value: 'hi' }]);
    await supervisor.stop();
  });

  test('the program is started only once the host has welcomed the process, never before', async () => {
    const seen: { stateAtStart?: string; answer?: unknown } = {};
    let supervisor: HostedSupervisor | undefined;
    const { program } = factory();
    const built = program.build;
    const waiting: HostedProgramFactory = {
      word,
      build: async context => {
        const made = await built(context);
        if ('refused' in made) return made;
        return {
          ...made,
          start: () => {
            seen.stateAtStart = supervisor?.status().state;
            void context.host('s1' as BusRequestId, 'config.read', { key: 'x' } as never).then(answer => {
              seen.answer = answer;
            });
          },
        };
      },
    };
    const made = rig(waiting, [], true);
    supervisor = made.supervisor;
    await supervisor.start();
    await settle(12);
    expect(seen.stateAtStart).toBe('up');
    expect(seen.answer).toEqual({ ok: true, value: { read: { key: 'x' } } });
    await supervisor.stop();
  });

  test('a start that comes while a stop is still draining waits for it and then starts a new process: not lost', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    let first = true;
    const { program } = factory({
      stop: async () => {
        if (!first) return;
        first = false;
        await gate;
      },
    });
    const { supervisor, spawn } = rig(program);
    await supervisor.start();
    await settle();
    expect(supervisor.status().state).toBe('up');
    const stopping = supervisor.stop();
    await settle(12);
    expect(supervisor.status().state).toBe('draining');
    const starting = supervisor.start();
    await settle(12);
    release();
    await Promise.all([stopping, starting]);
    await settle(12);
    expect(spawn.starts).toHaveLength(2);
    expect(supervisor.status().state).toBe('up');
    await supervisor.stop();
  });
});
