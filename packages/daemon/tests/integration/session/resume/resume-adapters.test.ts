import { afterEach, describe, it } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionLaunchInstructions } from '@ferretry/protocol';
import should from 'should';
import {
  BunSqliteIndexFactory,
  DaemonStorageFactory,
  FileResumeTurnStore,
  InMemoryLaunchGate,
  KeyedSerialExecutor,
  NoMonitorSupervision,
  type PaneDeliveryOptions,
  type ResumeLaunchSpec,
  RuntimeEnvironment,
  SqliteHomeLockFactory,
  StateFileSystemFactory,
  StateHomeLayout,
  StorageResumeRepository,
  SystemClock,
  TmuxPaneDelivery,
  TmuxResumeLauncher,
} from '../../../../src/adapters/index.ts';
import {
  type AccountLaunchEnvironment,
  type AccountLaunchRenewal,
  parseSessionId,
  type SessionCredentialRotator,
  type TmuxCommandPort,
  TmuxController,
} from '../../../../src/lib/index.ts';
import { FakeTmuxServer } from '../../support/fake-tmux-server.ts';

const homes = new Set<string>();
const NOW = '2026-07-31T10:00:00.000Z';
const ID = parseSessionId('session-1');

async function openStorage() {
  const home = await mkdtemp(join(tmpdir(), 'ferretry-resume-test-'));
  homes.add(home);
  const factory = new DaemonStorageFactory(
    new RuntimeEnvironment({ FY_HOME: home }, () => '/home-must-not-be-used'),
    new StateFileSystemFactory(),
    new StateHomeLayout(),
    new SqliteHomeLockFactory(),
    new BunSqliteIndexFactory(),
    new SystemClock(() => new Date(NOW)),
    () => new KeyedSerialExecutor(),
  );
  return { home, opened: await factory.open() };
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    name: 'Revive me',
    agent: '/opt/fleet/bin/claude-auto-loge',
    command: ['/opt/fleet/bin/claude-auto-loge'],
    cwd: '/workspace/project',
    mode: 'auto',
    turn: 3,
    tmuxSession: 'fy-session-1',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** A tmux server the test owns, answering the real command vocabulary the controller emits. */
class RecordingTmuxPort implements TmuxCommandPort {
  readonly calls: Array<readonly string[]> = [];
  alive = true;
  dead = false;
  promptReady = true;
  visible = 'the last frame';

  async execute(argv: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
    this.calls.push(argv);
    const command = argv[0];
    if (command === 'has-session') return this.result(this.alive ? '' : 'no such session', this.alive ? 0 : 1);
    // `#{pane_dead}|#{pane_dead_status}|#{cursor_x}|#{cursor_y}|#{pane_height}|#{pane_width}`
    if (command === 'display-message') return this.result(`${this.dead ? 1 : 0}||0|1|24|80\n`);
    if (command === 'capture-pane')
      return this.result(this.promptReady ? `${this.visible}\n> \n` : `${this.visible}\n`);
    return this.result('');
  }

  private result(stdout: string, code = 0) {
    return { stdout, stderr: '', code };
  }
}

afterEach(async () => {
  for (const home of homes) await rm(home, { recursive: true, force: true });
  homes.clear();
});

describe('resume turn store', () => {
  it('should write a numbered turn document atomically inside the session directory', async () => {
    // Arrange
    const { home, opened } = await openStorage();
    const store = new FileResumeTurnStore(() => join(home, 'sessions', 'session-1'));

    // Act
    const file = await store.writeTurn(ID, 4, 'Continue the assigned task.\n');

    // Assert
    should(file).endWith('turns/turn-004.md');
    should(await readFile(file, 'utf8')).equal('Continue the assigned task.\n');
    should((await stat(file)).mode & 0o777).equal(0o600);
    await opened.storage.close();
  });

  it('should remove stale completion markers, and tolerate ones that were never written', async () => {
    // Arrange — a `done` marker from the previous turn would end the new turn the moment it starts.
    const { home, opened } = await openStorage();
    const directory = join(home, 'sessions', 'session-1');
    const store = new FileResumeTurnStore(() => directory);
    await store.writeTurn(ID, 4, 'anything');
    await writeFile(join(directory, 'done.marker'), 'done', 'utf8');

    // Act
    await store.clearMarkers(ID);
    await store.clearMarkers(ID);

    // Assert
    await should(stat(join(directory, 'done.marker'))).be.rejected();
    await opened.storage.close();
  });
});

describe('storage resume repository', () => {
  it('should read a durable session as a resume target', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config({ label: 'my-batch', retry: { transientAttempts: 2 } }));
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped', retryAttempt: 1 });

    // Act
    const actual = await new StorageResumeRepository(opened.storage).read(ID);

    // Assert
    should(actual).deepEqual({
      id: ID,
      status: 'stopped',
      mode: 'auto',
      cwd: '/workspace/project',
      label: 'my-batch',
      turn: 3,
      retryAttempt: 1,
      transientRetryBudget: 2,
    });
    await opened.storage.close();
  });

  it('should take the turn from the document that actually moves', async () => {
    // Both documents carry a turn and only the STATE's is ever updated: a revive records the turn it
    // handed over through `transition({ turn })`, and nothing rewrites the configuration's copy.
    // Reading the configuration first froze every session at the turn it was created on, so the
    // SECOND revive planned the same number again and overwrote the first revive's assignment.
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped', turn: 7 });

    // Act
    const actual = await new StorageResumeRepository(opened.storage).read(ID);

    // Assert
    should(actual).have.property('turn', 7);
    await opened.storage.close();
  });

  it('should report nothing for a session that was never written', async () => {
    // Arrange
    const { opened } = await openStorage();

    // Act
    const actual = await new StorageResumeRepository(opened.storage).read(ID);

    // Assert
    should(actual).be.undefined();
    await opened.storage.close();
  });

  it('should refuse to guess at a record whose status or mode will not parse', async () => {
    // Arrange — resume replaces terminals, so acting on a record it could not read is the one
    // mistake that costs an operator a live agent.
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config({ mode: 'telepathy' }));
    await opened.storage.writeState(ID, { id: 'session-1', status: 'running' });
    const other = parseSessionId('session-2');
    await opened.storage.writeConfig(other, config({ id: 'session-2', tmuxSession: 'fy-session-2' }));
    await opened.storage.writeState(other, { id: 'session-2', status: 'transcending' });

    // Act
    const actual = await Promise.all([
      new StorageResumeRepository(opened.storage).read(ID),
      new StorageResumeRepository(opened.storage).read(other),
    ]);

    // Assert
    should(actual).deepEqual([undefined, undefined]);
    await opened.storage.close();
  });

  it('should carry a pending question through, and drop one with no tool id', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, {
      id: 'session-1',
      status: 'running',
      pendingQuestion: { toolUseId: 'tool-1' },
      needsHumanKind: 'picker_cleanup',
    });
    const other = parseSessionId('session-2');
    await opened.storage.writeConfig(other, config({ id: 'session-2', tmuxSession: 'fy-session-2' }));
    await opened.storage.writeState(other, { id: 'session-2', status: 'running', pendingQuestion: {} });

    // Act
    const repository = new StorageResumeRepository(opened.storage);
    const actual = [await repository.read(ID), await repository.read(other)];

    // Assert
    should(actual[0]?.pendingQuestion).deepEqual({ toolUseId: 'tool-1' });
    should(actual[0]?.needsHumanKind).equal('picker_cleanup');
    should(actual[1]?.pendingQuestion).be.undefined();
    await opened.storage.close();
  });

  it('should list every readable session and silently skip the unreadable ones', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, { id: 'session-1', status: 'running' });
    const broken = parseSessionId('session-2');
    await opened.storage.writeConfig(broken, config({ id: 'session-2', tmuxSession: 'fy-session-2' }));
    await opened.storage.writeState(broken, { id: 'session-2', status: 'nonsense' });

    // Act
    const actual = await new StorageResumeRepository(opened.storage).list();

    // Assert
    should(actual.map(item => item.id)).deepEqual(['session-1']);
    await opened.storage.close();
  });

  it('should write the state before it journals the event that describes it', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped', needsHumanKind: 'picker_cleanup' });

    // Act
    const actual = await new StorageResumeRepository(opened.storage).transition(ID, {
      event: 'session.resumed',
      status: 'running',
      retryAttempt: 0,
      reason: 'revived by an operator',
      clearNeedsHuman: true,
    });

    // Assert
    should(actual.status).equal('running');
    should(actual.needsHumanKind).be.undefined();
    should(actual.retryAttempt).equal(0);
    const state = (await opened.storage.readState(ID)) as Record<string, unknown>;
    should(state.reason).equal('revived by an operator');
    await opened.storage.close();
  });

  it('should replace the launch record on a relaunch and keep it through a transition that launched nothing', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    const before = { sections: [{ id: 'tools', chars: 10 }], mode: 'auto', questions: false };
    const after: SessionLaunchInstructions = {
      sections: [
        { id: 'tools', chars: 10 },
        { id: 'pack', chars: 20 },
      ],
      mode: 'auto',
      questions: false,
    };
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped', launchInstructions: before });
    const repository = new StorageResumeRepository(opened.storage);

    // Act
    await repository.transition(ID, { event: 'session.resuming', status: 'starting' });
    const kept = (await opened.storage.readState(ID)) as Record<string, unknown>;
    await repository.transition(ID, { event: 'session.resumed', status: 'running', launchInstructions: after });
    const replaced = (await opened.storage.readState(ID)) as Record<string, unknown>;

    // Assert
    should(kept.launchInstructions).deepEqual(before);
    should(replaced.launchInstructions).deepEqual(after);
    await opened.storage.close();
  });

  it('should drop the ended pane’s verdict when a revive relaunches it, and keep it through a transition that launched nothing', async () => {
    // Arrange: what the exit observer writes when a daemon stop's SIGTERM ends the agent (2026-12-16).
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    const exited = {
      id: 'session-1',
      status: 'failed',
      health: 'crashed',
      reason: 'the agent exited on its own (exit status 143)',
      finishedAt: NOW,
      exitCode: 143,
    };
    await opened.storage.writeState(ID, exited);
    const repository = new StorageResumeRepository(opened.storage);

    // Act
    await repository.transition(ID, { event: 'session.composer_discarded', reason: 'pane replaced by a revive' });
    const discarded = (await opened.storage.readState(ID)) as Record<string, unknown>;
    await repository.transition(ID, { event: 'session.resuming', status: 'starting' });
    await repository.transition(ID, { event: 'session.resumed', status: 'running' });
    const revived = (await opened.storage.readState(ID)) as Record<string, unknown>;

    // Assert: nothing about the new agent says it exited, crashed or finished.
    should(discarded).containDeep({ health: 'crashed', exitCode: 143, finishedAt: NOW });
    should(revived.status).equal('running');
    for (const field of ['reason', 'health', 'exitCode', 'finishedAt']) should(revived).not.have.property(field);
    await opened.storage.close();
  });

  it('should keep a health the relaunch did not come from: a stalled ferret stays stalled until it moves', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped', health: 'stalled' });

    // Act
    await new StorageResumeRepository(opened.storage).transition(ID, { event: 'session.resuming', status: 'starting' });

    // Assert
    should(await opened.storage.readState(ID)).containDeep({ health: 'stalled' });
    await opened.storage.close();
  });

  it('should clear a pending question on the transition that abandons it', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config());
    await opened.storage.writeState(ID, {
      id: 'session-1',
      status: 'stopped',
      pendingQuestion: { toolUseId: 'tool-1' },
    });

    // Act
    const actual = await new StorageResumeRepository(opened.storage).transition(ID, {
      event: 'session.question_cancelled',
      clearPendingQuestion: true,
      data: { abandoned: true },
    });

    // Assert
    should(actual.pendingQuestion).be.undefined();
    await opened.storage.close();
  });

  it('should refuse to report success for a transition it can no longer read back', async () => {
    // Arrange
    const { opened } = await openStorage();
    await opened.storage.writeConfig(ID, config({ mode: 'telepathy' }));
    await opened.storage.writeState(ID, { id: 'session-1', status: 'stopped' });

    // Act / Assert
    await should(
      new StorageResumeRepository(opened.storage).transition(ID, { event: 'session.resumed', status: 'running' }),
    ).be.rejectedWith(/unreadable after a resume transition/u);
    await opened.storage.close();
  });
});

describe('tmux resume launcher', () => {
  function launcher(
    port: TmuxCommandPort,
    options: PaneDeliveryOptions = {},
    snapshots?: { write(id: string, text: string): Promise<void> },
  ) {
    const controller = new TmuxController(port);
    return new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
      }),
      new TmuxPaneDelivery(controller, async () => {}, options),
      snapshots,
    );
  }

  it('should observe a live prompt-ready pane', async () => {
    // Arrange
    const port = new RecordingTmuxPort();

    // Act
    const actual = await launcher(port).observe(ID);

    // Assert
    should(actual).deepEqual({ alive: true, dead: false, promptReady: true });
  });

  it('should capture the final frame before the pane is destroyed', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const writes: Array<readonly [string, string]> = [];
    const subject = launcher(port, {}, { write: async (id, text) => void writes.push([id, text]) });

    // Act
    await subject.snapshot(ID);

    // Assert
    should(writes).have.length(1);
    should(writes[0]?.[0]).equal(ID);
    should(writes[0]?.[1]).containEql('the last frame');
  });

  it('should address only this session name when it kills or relaunches', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const subject = launcher(port);

    // Act
    await subject.kill(ID, 'cleanup before resume');
    // The kill is what makes the name free again; the controller refuses to launch over a live one.
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    const addressed = port.calls.flat().filter(argument => argument.startsWith('fy-'));
    should(new Set(addressed)).deepEqual(new Set(['fy-session-1']));
  });

  it('should hand the replacement pane the session identity and the environment it already had', async () => {
    // A PANE READS ITS ENVIRONMENT AT LAUNCH, so whatever a revive omits is gone for the rest of that
    // incarnation. This path passed no environment at all: a revived teammate lost its board
    // capability, and — with `FY_SESSION_ID` now the way an agent names itself — would have come back
    // unable to attribute a single message, which reads as the peer having gone quiet rather than as a
    // relaunch defect. The identity is derived from the id, so it survives an absent spec environment.
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const withStoredEnvironment = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        env: { FY_SESSION_BOARD_CAPABILITY: 'stored-secret' },
      }),
      new TmuxPaneDelivery(controller, async () => {}),
    );

    // Act — the controller refuses to launch over a live name, so the pane is gone in both cases.
    port.alive = false;
    await withStoredEnvironment.relaunch(ID);
    // The same revive for a session that has no stored environment at all, which is the normal case.
    await launcher(port).relaunch(ID);

    // Assert
    const launches = port.calls.filter(call => call[0] === 'new-session');
    should(launches).have.length(2);
    should(launches[0]).containDeep(['-e', 'FY_SESSION_BOARD_CAPABILITY=stored-secret']);
    should(launches[0]).containDeep(['-e', `FY_SESSION_ID=${ID}`]);
    should(launches[1]).containDeep(['-e', `FY_SESSION_ID=${ID}`]);
    // `-e` is an option of new-session, so it has to precede the agent word to be an environment entry
    // at all rather than an argument handed to the agent.
    should(launches[1]?.indexOf('-e')).be.below(launches[1]?.indexOf('/opt/fleet/bin/agent') ?? -1);
  });

  it('should relaunch with the hypermedia default of the session mode, and let a stored switch win', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const revive = async (mode: 'auto' | 'interactive', env: Record<string, string>) => {
      await new TmuxResumeLauncher(
        controller,
        async () => ({
          tmuxSession: 'fy-session-1',
          cwd: '/workspace/project',
          command: ['/opt/fleet/bin/agent'],
          env,
          mode,
        }),
        new TmuxPaneDelivery(controller, async () => {}),
      ).relaunch(ID);
    };

    // Act
    port.alive = false;
    await revive('interactive', {});
    await revive('auto', {});
    await revive('auto', { FY_HYPERMEDIA: '1' });

    // Assert
    const launches = port.calls.filter(call => call[0] === 'new-session');
    should(launches[0]).containDeep(['-e', 'FY_HYPERMEDIA=1']);
    should(launches[1]).containDeep(['-e', 'FY_HYPERMEDIA=0']);
    should(launches[2]).containDeep(['-e', 'FY_HYPERMEDIA=1']);
  });

  it('should answer what the replacement pane was told when it knows the binary name, and nothing otherwise', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const named = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        env: { FY_SESSION_MODE: 'interactive', FY_LEARNING_PASSIVE: '1' },
        mode: 'interactive',
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'zz',
    );

    // Act
    port.alive = false;
    const told = await named.relaunch(ID);
    const untold = await launcher(port).relaunch(ID);

    // Assert
    should(told?.sections.map(section => section.id)).deepEqual([
      'tools',
      'settings',
      'notify',
      'board',
      'hypermedia',
      'learning',
    ]);
    should(told?.mode).equal('interactive');
    should(told?.questions).be.true();
    should(untold).be.undefined();
  });

  it('should relaunch with the argv built at launch rather than the one recorded', async () => {
    // A revive used to REPLAY the recorded argv, so whatever the daemon learned to put on a launch
    // since — a Read rule, the model the owner switched to — never reached the replacement process.
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const built: string[] = [];
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent', '--model', 'recorded'],
        relaunch: async () => {
          built.push('built');
          return ['/opt/fleet/bin/agent', '--model', 'current'];
        },
      }),
      new TmuxPaneDelivery(controller, async () => {}),
    );

    // Act — only the relaunch builds; reading the pane must not record a launch that never happened.
    await subject.observe(ID);
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    should(built).deepEqual(['built']);
    const launch = port.calls.find(call => call[0] === 'new-session') ?? [];
    should(launch).containDeep(['current']);
    should(launch).not.containEql('recorded');
  });

  it('should refuse to relaunch a session whose command is empty', async () => {
    // Arrange
    const subject = new TmuxResumeLauncher(
      new TmuxController(new RecordingTmuxPort()),
      async () => ({ tmuxSession: 'fy-session-1', mode: 'auto', cwd: '/workspace/project', command: [] }),
      new TmuxPaneDelivery(new TmuxController(new RecordingTmuxPort()), async () => {}),
    );

    // Act / Assert
    await should(subject.relaunch(ID)).be.rejectedWith(/empty command/u);
  });

  it('should answer the resume gate a large session comes back on before typing the turn', async () => {
    // Arrange — the menu a revive of a long-running session always lands on.
    const server = new FakeTmuxServer();
    server.bootCaptures = 2;
    server.modal = [
      'This session is 2h 45m old and 382k tokens.',
      '❯ 1. Resume from summary (recommended)',
      '  2. Resume full session as-is',
      "  3. Don't ask me again",
    ].join('\n');

    // Act
    await launcher(server).deliver(ID, 'read your new turn');

    // Assert — the menu was walked to "Resume full session", then the turn was delivered.
    should(server.calls.filter(call => call[0] === 'send-keys').map(call => call.at(-1))).containDeep([
      'Down',
      'Enter',
    ]);
    should(server.submitted).deepEqual(['read your new turn']);
  });

  it('should refuse to type into a pane whose harness is gone', async () => {
    // Arrange
    const server = new FakeTmuxServer();
    server.dead = true;

    // Act / Assert
    await should(launcher(server).deliver(ID, 'anything')).be.rejectedWith(/harness exited/u);
  });

  it('should give up rather than type into a terminal that never becomes ready', async () => {
    // Arrange
    const server = new FakeTmuxServer();
    server.bootCaptures = Number.MAX_SAFE_INTEGER;

    // Act / Assert
    await should(launcher(server, { readinessAttempts: 2 }).deliver(ID, 'anything')).be.rejectedWith(
      /did not become ready/u,
    );
    should(server.calls.some(call => call[0] === 'send-keys')).be.false();
  });

  it('should confirm an exit only when the pane itself agrees the harness is gone', async () => {
    // Arrange
    const alive = new RecordingTmuxPort();
    const gone = new RecordingTmuxPort();
    gone.alive = false;

    // Act
    const actual = [await launcher(alive).confirmExit(ID), await launcher(gone).confirmExit(ID)];

    // Assert
    should(actual[0]?.confirmed).be.false();
    should(actual[0]?.pane.promptReady).be.true();
    should(actual[1]?.confirmed).be.true();
  });

  it('should assume the harness is gone when even the probe fails', async () => {
    // Arrange
    const subject = new TmuxResumeLauncher(
      new TmuxController(new RecordingTmuxPort()),
      async () => {
        throw new Error('config is unreadable');
      },
      new TmuxPaneDelivery(new TmuxController(new RecordingTmuxPort()), async () => {}),
    );

    // Act
    const actual = await subject.confirmExit(ID);

    // Assert
    should(actual).deepEqual({ confirmed: true, pane: { alive: false, dead: true, promptReady: false } });
  });
});

describe('in-memory launch gate', () => {
  it('should report a registered launch as in flight until it is released', async () => {
    // Arrange
    const gate = new InMemoryLaunchGate(async () => {}, 1);

    // Act
    const registration = gate.register(ID);
    const during = gate.launching(ID);
    registration.release();

    // Assert
    should(during).be.true();
    should(gate.launching(ID)).be.false();
  });

  it('should answer immediately for a session with no launch in flight', async () => {
    // Arrange
    const gate = new InMemoryLaunchGate(async () => {}, 1);

    // Act
    const actual = await gate.awaitSettled(ID, 50);

    // Assert
    should(actual).be.true();
  });

  it('should report that a launch did not settle within the budget', async () => {
    // Arrange
    const gate = new InMemoryLaunchGate(async () => {}, 5);
    gate.register(ID);

    // Act
    const actual = await gate.awaitSettled(ID, 20);

    // Assert
    should(actual).be.false();
  });

  it('should resolve once the launch settles mid-wait', async () => {
    // Arrange
    const gate = new InMemoryLaunchGate(async () => {}, 1);
    const registration = gate.register(ID);

    // Act
    const settled = gate.awaitSettled(ID, 1_000);
    registration.release();

    // Assert
    should(await settled).be.true();
  });

  it('should ignore a late release from a registration that was already superseded', async () => {
    // Arrange
    const gate = new InMemoryLaunchGate(async () => {}, 1);
    const first = gate.register(ID);
    const second = gate.register(ID);

    // Act
    first.release();

    // Assert
    should(gate.launching(ID)).be.true();
    second.release();
    should(gate.launching(ID)).be.false();
  });
});

describe('unmounted monitor supervision', () => {
  it('should be a genuine no-op, since there is no monitor to arm or disarm', async () => {
    // Arrange
    const monitors = new NoMonitorSupervision();

    // Act / Assert
    await should(monitors.stop()).be.fulfilled();
    await should(monitors.start()).be.fulfilled();
  });
});

/**
 * A revive of an account a profile authenticates.
 *
 * The launch path resolves the profile per launch; so must this one. A replacement pane that came
 * back with no credential is a working agent destroyed by its own recovery — the harsher form of the
 * board-capability loss the case above exists for.
 */
describe('the resume launcher and a profile-authenticated account', () => {
  const profile = (env: Readonly<Record<string, string>>): AccountLaunchEnvironment => ({
    forWrapper: async () => env,
  });

  it('should hand the replacement the credential the account has now', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        env: { FY_SESSION_BOARD_CAPABILITY: 'stored-secret' },
        agent: '/opt/fleet/bin/agent',
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      profile({ ANTHROPIC_API_KEY: 'fixture-value' }),
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert — both halves, and the session's own still there.
    const launch = port.calls.filter(call => call[0] === 'new-session')[0];
    should(launch).containDeep(['-e', 'ANTHROPIC_API_KEY=fixture-value']);
    should(launch).containDeep(['-e', 'FY_SESSION_BOARD_CAPABILITY=stored-secret']);
    should(launch).containDeep(['-e', `FY_SESSION_ID=${ID}`]);
  });

  it('should hand the replacement the same media folder and question file', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async id => ({
        media: `/state/sessions/${id}/media`,
        questionAsked: `/state/sessions/${id}/question-asked.json`,
      }),
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    const launch = port.calls.filter(call => call[0] === 'new-session')[0];
    should(launch).containDeep(['-e', `FY_MEDIA_DIR=/state/sessions/${ID}/media`]);
    should(launch).containDeep(['-e', `FY_QUESTION_FILE=/state/sessions/${ID}/question-asked.json`]);
  });

  it('should let the session keep its own variable when a profile names the same one', async () => {
    // Arrange — a profile is shared by every account that lists it; a board capability is not.
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        env: { FY_SESSION_BOARD_CAPABILITY: 'this-session-only' },
        agent: '/opt/fleet/bin/agent',
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      profile({ FY_SESSION_BOARD_CAPABILITY: 'from-the-profile' }),
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    const launch = port.calls.filter(call => call[0] === 'new-session')[0];
    should(launch).containDeep(['-e', 'FY_SESSION_BOARD_CAPABILITY=this-session-only']);
    should(launch).not.containDeep(['-e', 'FY_SESSION_BOARD_CAPABILITY=from-the-profile']);
  });

  it('should ask for nothing when the spec cannot name the executable', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    let asked = 0;
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        forWrapper: async () => {
          asked += 1;
          return {};
        },
      },
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    should(asked).equal(0);
  });

  it('should let a refused profile take the revive down rather than revive without a credential', async () => {
    // Arrange
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        agent: '/opt/fleet/bin/agent',
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      {
        forWrapper: async () => {
          throw new Error('this daemon holds no secret named WORK_KEY');
        },
      },
    );

    // Act & Assert
    port.alive = false;
    await should(subject.relaunch(ID)).be.rejectedWith(/no secret named WORK_KEY/u);
    should(port.calls.filter(call => call[0] === 'new-session')).be.empty();
  });
});

/**
 * A revive and the account's chance to renew before the replacement runs it.
 *
 * A revive IS a launch: something a person set in motion is being kept alive, so the same attended
 * rule applies and the same two obligations do — before the pane, and never instead of it.
 */
describe('the resume launcher and a credential that can renew itself', () => {
  const reviving = (spec: Partial<ResumeLaunchSpec>, accountRenewal: AccountLaunchRenewal) => {
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const subject = new TmuxResumeLauncher(
      controller,
      async () => ({
        tmuxSession: 'fy-session-1',
        mode: 'auto',
        cwd: '/workspace/project',
        command: ['/opt/fleet/bin/agent'],
        ...spec,
      }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      accountRenewal,
    );
    return { port, subject };
  };

  it('should give the account its turn before the replacement pane exists', async () => {
    // Arrange
    const asked: string[] = [];
    const { port, subject } = reviving(
      { agent: '/opt/fleet/bin/agent' },
      {
        beforeLaunch: async wrapper => {
          asked.push(`${wrapper} @ ${String(port.calls.filter(call => call[0] === 'new-session').length)}`);
        },
      },
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert — asked once, about this account, while no replacement had been started yet.
    should(asked).deepEqual(['/opt/fleet/bin/agent @ 0']);
    should(port.calls.filter(call => call[0] === 'new-session')).have.length(1);
  });

  it('should ask for nothing when the spec cannot name the executable', async () => {
    // Arrange — the same rule the profile lookup follows: a spec with no executable names no account,
    // so there is nothing to renew and no fleet to read looking for one.
    let asked = 0;
    const { port, subject } = reviving(
      {},
      {
        beforeLaunch: async () => {
          asked += 1;
        },
      },
    );

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    should(asked).equal(0);
    should(port.calls.filter(call => call[0] === 'new-session')).have.length(1);
  });
});

/**
 * A revive and the session's own credential.
 *
 * A replacement pane is a new launch, so it is handed a credential the replaced pane never held: a
 * copy that leaked from the old pane stops authenticating with it. Only `relaunch` rotates — a read
 * that merely addresses the pane must never change what a live agent authenticates with.
 */
describe('the resume launcher and a credential issued per launch', () => {
  const rotating = (rotate: SessionCredentialRotator['rotate']) => {
    const port = new RecordingTmuxPort();
    const controller = new TmuxController(port);
    const order: string[] = [];
    let stored: Readonly<Record<string, string>> = { FY_SESSION_BOARD_CAPABILITY: 'replaced-pane-capability' };
    const subject = new TmuxResumeLauncher(
      controller,
      async () => {
        order.push('spec');
        return {
          tmuxSession: 'fy-session-1',
          mode: 'auto',
          cwd: '/workspace/project',
          command: ['/opt/fleet/bin/agent'],
          env: stored,
        };
      },
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        rotate: async id => {
          order.push(`rotate:${id}`);
          const hash = await rotate(id);
          stored = { FY_SESSION_BOARD_CAPABILITY: 'replacement-capability' };
          return hash;
        },
      },
    );
    return { port, order, subject };
  };

  it('should re-issue the credential before the replacement pane reads its environment', async () => {
    // Arrange
    const { port, order, subject } = rotating(async () => 'f'.repeat(64));

    // Act
    port.alive = false;
    await subject.relaunch(ID);

    // Assert
    const launches = port.calls.filter(call => call[0] === 'new-session');
    should(launches).have.length(1);
    should(launches[0]).containDeep(['-e', 'FY_SESSION_BOARD_CAPABILITY=replacement-capability']);
    should(launches[0]?.join(' ')).not.containEql('replaced-pane-capability');
    should(order[0]).equal(`rotate:${ID}`);
  });

  it('should never rotate when it only observes, captures or kills the pane', async () => {
    // Arrange — the reads a daemon restart, a monitor and a stop make of a pane that keeps running.
    const { order, subject } = rotating(async () => 'f'.repeat(64));

    // Act
    await subject.observe(ID);
    await subject.snapshot(ID);
    await subject.kill(ID, 'cleanup before resume');

    // Assert
    should(order.filter(step => step.startsWith('rotate:'))).deepEqual([]);
  });

  it('should launch nothing when the credential cannot be re-issued', async () => {
    // Arrange
    const { port, subject } = rotating(async () => {
      throw new Error('the environment could not be made durable');
    });

    // Act + Assert
    port.alive = false;
    await should(subject.relaunch(ID)).be.rejectedWith('the environment could not be made durable');
    should(port.calls.filter(call => call[0] === 'new-session')).have.length(0);
  });
});

describe('tmux resume launcher › recording the replacement pane’s identity', () => {
  /** A tmux whose `kill-session` can be made to fail, so a replacement that cannot be named cannot be removed. */
  class KillableTmux extends RecordingTmuxPort {
    unkillable = false;
    override async execute(argv: readonly string[]): Promise<{ stdout: string; stderr: string; code: number }> {
      // The kill is one command list that releases the control clients first, so it is found by name.
      if (argv.includes('kill-session')) {
        this.calls.push(argv);
        if (this.unkillable) return { stdout: '', stderr: 'no permission', code: 1 };
        this.alive = false;
        return { stdout: '', stderr: '', code: 0 };
      }
      const result = await super.execute(argv);
      if (argv[0] === 'new-session') this.alive = true;
      return result;
    }
  }

  function subject(failures: number, unkillable = false) {
    const port = new KillableTmux();
    port.alive = false;
    port.unkillable = unkillable;
    const controller = new TmuxController(port);
    const registrations: string[] = [];
    let remaining = failures;
    // The SHIPPED retry policy, deliberately not overridden: the bound this daemon actually applies
    // is part of what these tests are about, and a fake one would prove a policy nothing runs.
    const launcher = new TmuxResumeLauncher(
      controller,
      async () => ({ tmuxSession: 'fy-session-1', mode: 'auto', cwd: '/workspace/project', command: ['/opt/agent'] }),
      new TmuxPaneDelivery(controller, async () => {}),
      undefined,
      undefined,
      {
        registerSession: async (_id, tmuxSession) => {
          if (remaining > 0) {
            remaining -= 1;
            throw new Error('tmux has not proved the pane');
          }
          registrations.push(tmuxSession);
        },
      },
    );
    return { port, launcher, registrations };
  }

  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

  it('should retry a registration that lost the race with the pane it is about', async () => {
    // Arrange — both ways this write fails are races with the launch that just happened.
    const { port, launcher, registrations } = subject(2);

    // Act
    await launcher.relaunch(ID);

    // Assert — the identity names the replacement, and no pane was thrown away over a race.
    should(registrations).deepEqual(['fy-session-1']);
    should(port.calls.some(call => call.includes('kill-session'))).be.false();
  });

  it('should tear the replacement down and FAIL when its identity cannot be recorded at all', async () => {
    // Arrange — a live pane nothing can name is worse than no pane.
    const { port, launcher, registrations } = subject(Number.POSITIVE_INFINITY);

    // Act
    const failure = await launcher.relaunch(ID).then(() => undefined, message);

    // Assert
    should(failure).match(/could not be registered \(tmux has not proved the pane\)/u);
    should(failure).match(/the unregistered replacement pane was killed/u);
    should(registrations).be.empty();
    should(port.calls.some(call => call.includes('kill-session'))).be.true();
  });

  it('should say so when it could not even kill the replacement it cannot name', async () => {
    // Arrange
    const { launcher } = subject(Number.POSITIVE_INFINITY, true);

    // Act
    const failure = await launcher.relaunch(ID).then(() => undefined, message);

    // Assert — the worst state this daemon can be in must not be the quietest one.
    should(failure).match(/could not be killed either/u);
  });
});
