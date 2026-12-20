/**
 * PARITY ON REAL EVIDENCE: the inline observer host against the pre-3a path, side by side.
 *
 * Stage 3a (`docs/design/session-workers.md` §4.3) must not change what a person sees. Each scenario
 * here drives ONE real tmux pane — a frame player redrawing what each harness draws — and appends the
 * same transcript lines to two real transcripts, then lets two daemons' worth of storage observe it:
 *
 *   - the PRE-3a PATH: `SessionTurnWatcher` over `StorageTurnPorts` (which re-reads every state
 *     document per tick) and a verbatim copy of the composition root's old `projectSessionEvidence`;
 *   - the INLINE HOST: `InlineObserverHost`, told its facts by storage, writing through
 *     `SessionObservationApplier`.
 *
 * Both must journal the same `turn.*` events in the same order and end on the same `state.json`.
 * (Send evidence parity is the pure fold's and lives in the unit replay suite: the send tracker's
 * ports did not change.)
 */
import { afterEach, describe, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFile, chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SessionState, SessionStateSchema } from '../../../../../daemon/lib/protocol/session.ts';
import should from 'should';
import { InlineObserverHost } from '../../../../../daemon/adapters/session/observer/inline-observer-host.ts';
import {
  recordTurnChange,
  SessionObservationApplier,
} from '../../../../../daemon/adapters/session/observer/session-observation-applier.ts';
import { KeyedSerialExecutor } from '../../../../../daemon/adapters/storage/keyed-serial-executor.ts';
import type { DaemonStorage } from '../../../../../daemon/adapters/storage/session-storage.ts';
import type { SessionObserverHost } from '../../../../../daemon/lib/session/observer/host.ts';
import { SessionObserver } from '../../../../../daemon/lib/session/observer/observer.ts';
import type { SessionTranscriptTail } from '../../../../../daemon/lib/session/peers/reads.ts';
import type { PaneState } from '../../../../../daemon/lib/session/peers/tmux.ts';
import { turnPaneEvidenceOf } from '../../../../../daemon/lib/session/observer/pane.ts';
import type { SessionTurnPorts, TurnWatchSession } from '../../../../../daemon/lib/session/peers/turn.ts';
import { parseSessionId, type SessionId } from '../../../../../daemon/lib/session-id.ts';
import { MemoryAnswerLedger, testTurnWatcher } from '../../../../support/daemon/observer-peers.ts';
import { parityTmux, tmuxPort } from '../../../../support/daemon/observer-parity-tmux.ts';
import {
  SCRIPTED_PANE_FRAMES,
  SCRIPTED_PANE_PARSERS,
  SCRIPTED_PANE_WORK,
  SCRIPTED_QUESTIONS,
  scriptedTranscriptSource,
} from '../../../../support/daemon/observer-stand-ins.ts';
import { memoryStorage, sessionConfig, sessionState } from '../../../../support/daemon/storage.ts';
import { waitFor } from '../../support/wait-for.ts';

/*
 * THE OBSERVER'S PEERS IN CORE. The pre-3a path and the host under test read the same real tmux pane and the same
 * transcript files through the scripted peers in `tests/support/daemon/observer-stand-ins.ts` (the question
 * projection, the pane parsers and frames, the transcript source). What the real terminals and conversation code make of a real harness's screens and
 * records is those plugins' to test in their own suites.
 */
const {
  projectStructuredQuestion,
  reconcileAnswerEvidence,
  projectObservedRuntime,
  structuredQuestionStatePatch,
  observedRuntimeStatePatch,
} = SCRIPTED_QUESTIONS;

const NOW = '2026-10-22T08:00:00.000Z';
const clock = { now: () => NOW };
const cleanups = new Set<() => Promise<void>>();

afterEach(async () => {
  await Promise.all([...cleanups].map(cleanup => cleanup()));
  cleanups.clear();
});

const CLAUDE_IDLE = '  ? for shortcuts · ✻ Welcome back\n╭────────────────────╮\n│ > ';
const CLAUDE_WORKING = '⏺ Reading.\n✽ Pontificating… (3s · ↓ 1.2k tokens · esc to interrupt)\n\n│ > ';
const CLAUDE_PERMISSION = ' Do you want to proceed?\n ❯ 1. Yes\n   2. No, and tell Claude what to do differently';
const CODEX_IDLE = '  100% context left\n\n› Ask Codex to do anything';
const CODEX_WORKING = '• Working (5s • Esc to interrupt)\n\n› ';

const line = (record: object): string => `${JSON.stringify(record)}\n`;
const claudeUser = (id: string, content: unknown) =>
  line({
    type: 'user',
    sessionId: 's',
    uuid: id,
    parentUuid: null,
    timestamp: NOW,
    message: { role: 'user', content },
  });
const claudeAnswer = (id: string, stop: string | null, content: unknown[]) =>
  line({
    type: 'assistant',
    sessionId: 's',
    uuid: id,
    parentUuid: null,
    timestamp: NOW,
    message: { id: `m-${id}`, role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, content },
  });
const ASK = claudeAnswer('a-ask', 'tool_use', [
  {
    type: 'tool_use',
    id: 'toolu_ship',
    name: 'AskUserQuestion',
    input: {
      questions: [
        {
          question: 'Ship it?',
          header: 'Ship',
          multiSelect: false,
          options: [
            { label: 'Yes', description: 'ship' },
            { label: 'No', description: 'hold' },
          ],
        },
      ],
    },
  },
]);
const ANSWER = claudeUser('u-answer', [{ type: 'tool_result', tool_use_id: 'toolu_ship', content: 'Yes' }]);
const codexEvent = (type: string) => line({ timestamp: NOW, type: 'event_msg', payload: { type, turn_id: 'turn-1' } });
const CODEX_CONTEXT = line({ timestamp: NOW, type: 'turn_context', payload: { model: 'gpt-5.5', effort: 'high' } });

async function openStorage(_home: string): Promise<DaemonStorage> {
  return (await memoryStorage({ clock })).storage;
}

/** One side of the comparison: a storage home with its own transcript, observing the shared pane. */
interface Side {
  readonly storage: DaemonStorage;
  readonly transcript: string;
  readonly tail: SessionTranscriptTail;
  readonly ledger: MemoryAnswerLedger;
}

interface Pair {
  readonly id: SessionId;
  readonly reference: Side;
  readonly host: Side;
  /** One look by both: the turn tick, then (when asked) the question pass. */
  readonly look: (options?: { readonly questions?: boolean }) => Promise<void>;
  readonly frame: (text: string) => Promise<void>;
  readonly append: (text: string) => Promise<void>;
  readonly write: (fields: Partial<SessionState>) => Promise<void>;
}

/** The last non-blank rows of a frame or a capture, without trailing spaces, to tell whether a pane has drawn it. */
const lastRows = (text: string, count = 3): readonly string[] =>
  text
    .split('\n')
    .map(row => row.trimEnd())
    .filter(row => row !== '')
    .slice(-count);

async function pair(harness: 'claude' | 'codex', initialFrame: string): Promise<Pair> {
  const tmux = Bun.which('tmux');
  if (tmux === null) throw new Error('tmux is required for observer parity coverage');
  const root = await mkdtemp(join(tmpdir(), 'fy-observer-parity-'));
  const id = parseSessionId(`parity-${harness}`);
  const tmuxSession = `fy-parity-${harness}`;
  const frameFile = join(root, 'frame.txt');
  await writeFile(frameFile, initialFrame);
  const player = join(root, 'player.sh');
  await writeFile(
    player,
    [
      '#!/bin/sh',
      'last=""',
      'while :; do',
      `  now="$(cat '${frameFile}')"`,
      '  if [ "$now" != "$last" ]; then printf \'\\033[H\\033[2J%s\\n\\033[1A\' "$now"; last="$now"; fi',
      '  sleep 0.05',
      'done',
    ].join('\n'),
  );
  await chmod(player, 0o755);
  const socket = join(root, 'tmux.sock');
  const controller = parityTmux(tmux, socket);
  await controller.launch({ session: tmuxSession, cwd: root, command: ['/bin/sh', player], width: 100, height: 40 });

  const source = scriptedTranscriptSource(harness);
  const side = async (name: string): Promise<Side> => {
    const storage = await openStorage(join(root, name));
    await storage.writeConfig(id, sessionConfig(id, { name: 'Parity', tmuxSession, harness, mode: 'interactive' }));
    await storage.writeState(id, sessionState(id, { turn: 1 }));
    const transcript = join(root, `${name}.jsonl`);
    await writeFile(transcript, '');
    return {
      storage,
      transcript,
      tail: {
        tail: async (_id, limit) => ({ kind: 'read', events: (await source.read(transcript)).events.slice(-limit) }),
      },
      ledger: new MemoryAnswerLedger(),
    };
  };
  const reference = await side('reference');
  const host = await side('host');
  cleanups.add(async () => {
    await Bun.spawn([tmux, '-S', socket, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' }).exited;
    await reference.storage.close();
    await host.storage.close();
    await rm(root, { recursive: true, force: true });
  });

  // THE PRE-3a PATH.
  const turnPorts = (owner: Side) => {
    const frames = SCRIPTED_PANE_FRAMES(tmuxPort(tmux, socket), clock);
    const paneState = async (): Promise<PaneState | undefined> => await frames.state(tmuxSession);
    const ports: SessionTurnPorts & { paneState(id: SessionId): Promise<PaneState | undefined> } = {
      sessions: async () => {
        const read = await Promise.all(
          owner.storage.listSessions().map(async ({ id: listed }): Promise<TurnWatchSession | undefined> => {
            const parsed = SessionStateSchema.safeParse(await owner.storage.readState(listed));
            return parsed.success ? { id: listed, state: parsed.data } : undefined;
          }),
        );
        return read.filter((entry): entry is TurnWatchSession => entry !== undefined);
      },
      transcript: async session => {
        const tail = await owner.tail.tail(session, 400);
        return tail.kind === 'read' ? tail.events : undefined;
      },
      pane: async () => {
        const frame = await paneState();
        return frame === undefined ? undefined : turnPaneEvidenceOf(frame, SCRIPTED_PANE_PARSERS);
      },
      record: async (session, change, at) => await recordTurnChange(owner.storage, session, change, at),
      paneState,
      clock,
    };
    return ports;
  };
  const watcher = testTurnWatcher(turnPorts(reference));
  const referenceSerial = new KeyedSerialExecutor();
  const referenceProject = async (session: SessionId): Promise<void> => {
    const storage = reference.storage;
    const answerLedger = reference.ledger;
    await referenceSerial.runIfIdle(session, async () => {
      const transcript = await reference.tail.tail(session, 400);
      if (transcript.kind !== 'read') return;
      const current = SessionStateSchema.safeParse(await storage.readState(session));
      if (!current.success) return;
      const projection = projectStructuredQuestion(transcript.events);
      const answerEvidence = reconcileAnswerEvidence(await answerLedger.all(session), current.data, {
        ...(projection.kind === 'pending' ? { activeToolUseId: projection.question.toolUseId } : {}),
        ...(projection.kind === 'resolved' ? { resolvedToolUseId: projection.toolUseId } : {}),
      });
      for (const settlement of answerEvidence.settlements) await answerLedger.append(session, settlement);
      const answerRecords = [...answerEvidence.records.values()];
      const observedRuntime = projectObservedRuntime(transcript.events);
      const question = structuredQuestionStatePatch(current.data, projection, answerRecords);
      const patch = { ...question, ...observedRuntimeStatePatch(current.data, observedRuntime) };
      if (Object.keys(patch).length === 0) return;
      await storage.updateState(session, raw => {
        const verified = SessionStateSchema.safeParse(raw);
        if (!verified.success) return raw;
        const currentQuestion = structuredQuestionStatePatch(verified.data, projection, answerRecords);
        const currentPatch = { ...currentQuestion, ...observedRuntimeStatePatch(verified.data, observedRuntime) };
        if (Object.keys(currentPatch).length === 0) return raw;
        const next = { ...(raw as Record<string, unknown>), ...currentPatch };
        if (Object.hasOwn(currentQuestion, 'pendingQuestion') && currentQuestion.pendingQuestion === undefined)
          delete next.pendingQuestion;
        if (Object.hasOwn(currentQuestion, 'needsHumanKind') && currentQuestion.needsHumanKind === undefined)
          delete next.needsHumanKind;
        if (Object.hasOwn(currentQuestion, 'needsHuman') && currentQuestion.needsHuman === undefined)
          delete next.needsHuman;
        return next as typeof raw;
      });
    });
  };

  // THE HOST UNDER TEST: the inline host, or the worker host over it with a real session-worker thread.
  const hostPanes = turnPorts(host);
  const applier = new SessionObservationApplier(
    host.storage,
    host.ledger,
    new KeyedSerialExecutor(),
    SCRIPTED_QUESTIONS,
  );
  const fold = new SessionObserver(text => createHash('sha256').update(text, 'utf8').digest('hex'), SCRIPTED_QUESTIONS);
  const answerSerial = new KeyedSerialExecutor();
  const inline = new InlineObserverHost(
    {
      storage: host.storage,
      questionRoster: () => host.storage.listSessions().map(session => session.id),
      tail: host.tail,
      pane: async session => await hostPanes.pane(session),
      answers: host.ledger,
      answerSerial,
      applier,
      liveness: {
        screen: async () => {
          throw new Error('not looked at here');
        },
        transcript: async () => {
          throw new Error('not looked at here');
        },
        processes: async () => {
          throw new Error('not looked at here');
        },
        paneWork: SCRIPTED_PANE_WORK,
      },
      clock,
      yieldToLoop: async () => undefined,
      paneState: async session => await hostPanes.paneState(session),
      sendEvidence: { read: async () => ({ readable: false, inputs: [] }) },
      every: (intervalMs, tick) => {
        const timer = setInterval(tick, intervalMs);
        return () => clearInterval(timer);
      },
      turnWatcher: testTurnWatcher,
    },
    fold,
  );
  const observer: SessionObserverHost = inline;

  return {
    id,
    reference,
    host,
    look: async options => {
      // The question pass runs first, as the boot order (#689) and the observer's step both have it.
      if (options?.questions === true) {
        await referenceProject(id);
        await observer.questions();
      }
      // what a tick is to the reference — a fresh look, applied before it returns.
      await observer.turns.run();
    },
    frame: async text => {
      await writeFile(frameFile, text);
      // Until the pane shows it: the player redraws on its own poll, and a terminal paints bytes in order, so
      // the frame's last rows on screen mean the rows above them are too.
      const wanted = lastRows(text);
      await waitFor(async () => {
        const screen = await controller.visible(tmuxSession);
        const shown = screen === undefined ? undefined : lastRows(screen);
        return shown?.length === wanted.length && shown.every((row, index) => row === wanted[index]);
      }, 'the pane to draw the frame');
    },
    append: async text => {
      await appendFile(reference.transcript, text);
      await appendFile(host.transcript, text);
    },
    write: async fields => {
      for (const storage of [reference.storage, host.storage])
        await storage.updateState(id, raw => ({ ...(raw as Record<string, unknown>), ...fields }));
    },
  };
}

const journal = async (side: Side, id: SessionId) =>
  (await side.storage.replay(id)).events.map(event => ({ type: event.type, data: event.data }));
const state = async (side: Side, id: SessionId) => await side.storage.readState(id);

async function shouldAgree(subject: Pair): Promise<void> {
  const recorded = await journal(subject.host, subject.id);
  const expected = await journal(subject.reference, subject.id);
  // The inline host samples on the same tick as the reference, so it journals exactly the same.
  should(recorded).deepEqual(expected);
  should(await state(subject.host, subject.id)).deepEqual(await state(subject.reference, subject.id));
  should(await subject.host.ledger.all(subject.id)).deepEqual(await subject.reference.ledger.all(subject.id));
}

describe('the inline observer host against the pre-3a path, over real panes and transcripts', () => {
  it('should journal and record the same Claude turn: idle, working, permission, ended', async () => {
    // Arrange
    const subject = await pair('claude', CLAUDE_IDLE);
    await subject.frame(CLAUDE_IDLE);

    // Act
    await subject.look();
    await subject.append(claudeUser('u1', 'go'));
    await subject.frame(CLAUDE_WORKING);
    await subject.look();
    await subject.frame(CLAUDE_PERMISSION);
    await subject.look();
    await subject.look();
    await subject.frame(CLAUDE_WORKING);
    await subject.look();
    await subject.append(claudeAnswer('a1', 'end_turn', [{ type: 'text', text: 'done' }]));
    await subject.frame(CLAUDE_IDLE);
    await subject.look({ questions: true });
    await subject.look({ questions: true });

    // Assert
    const turns = (await journal(subject.reference, subject.id)).filter(event => event.type.startsWith('turn.'));
    should(turns.map(event => (event.data as { to: string | null }).to)).deepEqual([
      'your-turn',
      'working',
      'needs-input',
      'working',
      'your-turn',
    ]);
    await shouldAgree(subject);
  });

  it('should journal and record the same Codex turn and its observed runtime', async () => {
    // Arrange
    const subject = await pair('codex', CODEX_IDLE);
    await subject.frame(CODEX_IDLE);

    // Act
    await subject.append(codexEvent('task_started'));
    await subject.append(CODEX_CONTEXT);
    await subject.frame(CODEX_WORKING);
    await subject.look({ questions: true });
    await subject.append(codexEvent('task_complete'));
    await subject.frame(CODEX_IDLE);
    await subject.look();
    await subject.look();

    // Assert
    const ended = (await state(subject.host, subject.id)) as Record<string, unknown>;
    should(ended.observedModel).equal('gpt-5.5');
    should(ended.turnState).equal('your-turn');
    await shouldAgree(subject);
  });

  it('should project the same structured question, its answer, and the stop that ends the turn', async () => {
    // Arrange
    const subject = await pair('claude', CLAUDE_WORKING);
    await subject.frame(CLAUDE_WORKING);

    // Act — asked: the question pass projects it, the turn reads needs-input.
    await subject.append(claudeUser('u1', 'go'));
    await subject.append(ASK);
    await subject.look({ questions: true });
    await subject.look({ questions: true });
    const asked = (await state(subject.host, subject.id)) as Record<string, unknown>;
    // Answered in the harness: the picker clears and the turn goes on.
    await subject.append(ANSWER);
    await subject.look({ questions: true });
    await subject.look({ questions: true });
    // Stopped: the turn record is cleared and never given back.
    await subject.write({ status: 'stopped' });
    await subject.look({ questions: true });
    await subject.look();

    // Assert
    should(asked.status).equal('awaiting_question');
    should(asked.turnState).equal('needs-input');
    should(((await state(subject.host, subject.id)) as Record<string, unknown>).turnState).be.undefined();
    await shouldAgree(subject);
  });
});
