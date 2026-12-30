import { describe, it } from 'bun:test';
import should from 'should';
import { LimitsPlacement } from '../../../../daemon/adapters/cgroups/index.ts';
import {
  type CgroupHostFacts,
  CgroupLaunchPlanner,
  EnforcementRuntime,
  type EnforcementState,
  fleetSliceProperties,
  type FleetUse,
  hardEdgeWaits,
  sessionOfSlice,
  sliceCgroupPath,
  VOICE_SLICE,
} from '../../../../daemon/lib/cgroups/index.ts';
import { GIBIBYTE, type LimitsConfig, resolveLimits, voiceLimits } from '../../../../daemon/lib/protocol/limits.ts';

const host = (gib: number, cpus = 4): CgroupHostFacts => ({
  platform: 'linux',
  unifiedHierarchy: true,
  cpus,
  physicalBytes: gib * GIBIBYTE,
  memoryCeilingBytes: gib * GIBIBYTE,
  ceilingSource: 'the machine’s memory',
  swapBytes: 0,
});

function planner(
  setup: {
    readonly config?: LimitsConfig;
    readonly state?: EnforcementState;
    readonly gib?: number;
    readonly use?: () => Promise<FleetUse | 'unreadable' | undefined>;
    readonly refuse?: string;
    readonly runtime?: EnforcementRuntime;
  } = {},
) {
  const ran: (readonly string[])[] = [];
  const warnings: string[] = [];
  const subject = new CgroupLaunchPlanner({
    limits: async () => setup.config ?? {},
    host: host(setup.gib ?? 8),
    commands: {
      execute: async argv => {
        ran.push(argv);
        return setup.refuse === undefined
          ? { code: 0, stdout: '', stderr: '' }
          : { code: 1, stdout: '', stderr: setup.refuse };
      },
    },
    sessions: { facts: async () => ({}) },
    enforcement:
      setup.runtime ??
      new EnforcementRuntime(
        async () => setup.state ?? { kind: 'cgroups', ionice: true },
        () => 1_000_000,
      ),
    nonce: () => 'a1',
    warn: message => warnings.push(message),
    ...(setup.use === undefined ? {} : { fleetUse: setup.use }),
  });
  return { subject, ran, warnings };
}

describe('the place of the voice host', () => {
  it('should be a slice below the ferrets, ready with a hard edge, no swap and a processor cap before voice starts', async () => {
    // Arrange
    const { subject, ran } = planner({ gib: 8 });

    // Act
    const place = await subject.voice();

    // Assert
    should(place).deepEqual({
      kind: 'slice',
      slice: 'ferretry_fleet-voice.slice',
      memoryMaxBytes: Math.floor(3.2 * GIBIBYTE),
      cpus: 3,
    });
    should(ran.map(argv => argv[4])).containDeepOrdered(['ferretry_fleet.slice', 'ferretry_fleet-voice.slice']);
    should(ran[1]).containDeep([
      'CPUWeight=2000',
      'CPUQuota=300%',
      `MemoryMax=${Math.floor(3.2 * GIBIBYTE)}`,
      'MemorySwapMax=0',
      'TasksMax=512',
    ]);
    // The scope is proven around `true` before voice is told to use it.
    should(ran[2]?.at(-1)).equal('true');
    should(ran[2]).containEql('--slice=ferretry_fleet-voice.slice');
  });

  it('should be counted in the ferrets’ budget and never be taken for a ferret', () => {
    should(sliceCgroupPath(VOICE_SLICE)).deepEqual(['ferretry_fleet.slice', 'ferretry_fleet-voice.slice']);
    should(sessionOfSlice(VOICE_SLICE)).be.undefined();
  });

  it('should be nowhere special, and say why, where limits are off or cannot be kept', async () => {
    should(await planner({ config: { enabled: false } }).subject.voice()).deepEqual({
      kind: 'open',
      because: 'limits are switched off',
    });
    should(
      await planner({
        state: { kind: 'direct', reason: 'no user manager', ionice: false } as EnforcementState,
      }).subject.voice(),
    ).deepEqual({ kind: 'open', because: 'no user manager' });
    should(
      await planner({ state: { kind: 'priority', wrapper: 'nice' } as EnforcementState }).subject.voice(),
    ).deepEqual({
      kind: 'open',
      because: 'this system has no hard limits',
    });
    const refused = planner({ refuse: 'Failed to connect to bus' });
    should(await refused.subject.voice()).deepEqual({ kind: 'open', because: 'Failed to connect to bus' });
    should(refused.warnings).deepEqual(['starting voice without its limits: Failed to connect to bus']);
  });

  it('should be refused in one sentence when the owner asked for limits and this computer cannot keep them', async () => {
    // Arrange
    const { subject } = planner({ config: { enabled: true }, refuse: 'Failed to connect to bus' });
    const placement = new LimitsPlacement(
      {
        command: async (_ferret, command) => command,
        voice: async () => await subject.voice(),
        voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }),
      },
      { agentBegan: async () => undefined, endWithAgent: async () => undefined, noteStarted: async () => undefined },
    );

    // Act
    const place = await placement.voice();

    // Assert
    should(place).deepEqual({
      ok: false,
      error: 'limits are switched on in limits.yaml but cannot be applied: Failed to connect to bus',
    });
    should(
      (
        await new LimitsPlacement(
          {
            command: async (_ferret, command) => command,
            voice: async () => ({ kind: 'open', because: 'x' }),
            voiceRoom: async () => ({ bytes: 0, cores: 1, hard: false }),
          },
          {
            agentBegan: async () => undefined,
            endWithAgent: async () => undefined,
            noteStarted: async () => undefined,
          },
        ).voice()
      ).ok,
    ).be.true();
  });
});

describe('what ferrets and voice may take together', () => {
  for (const [gib, soft, hard, voice] of [
    [3, 1.5, 2.25, 1.2],
    [4, 2, 3, 1.6],
    [6, 3, 4.5, 2.4],
    [7.6, 3.8, 5.7, 3.04],
    [8, 4, 6, 3.2],
    [10, 6, 8, 4],
    [16, 12, 14, 4.5],
    [48, 44, 46, 4.5],
  ] as const)
    it(`should be ${soft} / ${hard} GiB on a computer with ${gib} GiB, of that ${voice} for voice`, () => {
      const { fleet } = resolveLimits({}, { memoryCeilingBytes: gib * GIBIBYTE });
      should((fleet.memoryHigh as number) / GIBIBYTE).be.approximately(soft, 1e-6);
      should((fleet.memoryMax as number) / GIBIBYTE).be.approximately(hard, 1e-6);
      should(voiceLimits(host(gib)).memoryMaxBytes / GIBIBYTE).be.approximately(voice, 1e-6);
    });

  for (const [cpus, most] of [
    [1, 1],
    [2, 1],
    [4, 3],
    [8, 4],
    [32, 4],
  ] as const)
    it(`should give voice ${most} of ${cpus} processors`, () => {
      should(voiceLimits(host(8, cpus)).cpus).equal(most);
    });
});

describe('an edge that is lowered while ferrets run', () => {
  /** A person lowers the hard edge by hand, from the 3 GiB of a computer with 4. */
  const config: LimitsConfig = { fleet: { memoryMax: '2G' } };
  const lowered = resolveLimits(config, { memoryCeilingBytes: 4 * GIBIBYTE }).fleet;

  it('should wait while the ferrets hold more than the new hard edge, and be written once they hold less', async () => {
    // Arrange
    let currentBytes = 2.5 * GIBIBYTE;
    const { subject, ran } = planner({ gib: 4, config, use: async () => ({ currentBytes, maxBytes: 3 * GIBIBYTE }) });

    // Act
    await subject.command('s1', ['claude']);
    currentBytes = GIBIBYTE;
    await subject.command('s2', ['claude']);

    // Assert
    const fleet = ran.filter(argv => argv[4] === 'ferretry_fleet.slice');
    should(fleet[0]).containEql(`MemoryHigh=${lowered.memoryHigh}`);
    should(fleet[0]?.filter(word => word.startsWith('MemoryMax'))).be.empty();
    should(fleet[1]).containDeep([`MemoryHigh=${lowered.memoryHigh}`, `MemoryMax=${2 * GIBIBYTE}`]);
  });

  it('should keep a slice without an edge open while it holds more, and never hold back an edge that goes up', () => {
    should(hardEdgeWaits(lowered, { currentBytes: 3 * GIBIBYTE, maxBytes: null })).be.true();
    should(hardEdgeWaits(lowered, { currentBytes: 3 * GIBIBYTE, maxBytes: GIBIBYTE })).be.false();
    should(hardEdgeWaits(lowered, { currentBytes: GIBIBYTE, maxBytes: 3 * GIBIBYTE })).be.false();
    should(hardEdgeWaits({ ...lowered, memoryMax: null }, { currentBytes: 1, maxBytes: 1 })).be.false();
  });

  it('should write the edge when there is no slice yet, and leave it alone when the slice does not say what it holds', async () => {
    const none = planner({ gib: 4, config, use: async () => undefined });
    await none.subject.command('s1', ['claude']);
    should(none.ran[0]).containDeep([...fleetSliceProperties(lowered, host(4))]);
    const fails = async (): Promise<never> => {
      throw new Error('EIO');
    };
    for (const use of [async () => 'unreadable' as const, fails]) {
      const { subject, ran } = planner({ gib: 4, config, use });
      await subject.command('s1', ['claude']);
      should(ran[0]).containEql(`MemoryHigh=${lowered.memoryHigh}`);
      should(ran[0]?.filter(word => word.startsWith('MemoryMax'))).be.empty();
    }
  });

  it('should never write or wipe what the status says of a ferret that could not be limited', async () => {
    // Arrange
    const runtime = new EnforcementRuntime(
      async () => ({ kind: 'cgroups', ionice: true }),
      () => 1_000_000,
    );
    runtime.recordLaunchFailure('a ferret could not be limited');
    const { subject } = planner({ runtime });

    // Act
    await subject.voice();

    // Assert
    should(runtime.lastLaunchFailure()).equal('a ferret could not be limited');
  });
});
