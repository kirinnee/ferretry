import type { FormKey } from '@ferretry/core-ferrets/contract';
import { AsksWardenAgenda, NoticeEntries } from '../../../daemon/asks.ts';
import { agendaDialogNotices, dialogWait } from '../../../daemon/dialogs.ts';
import {
  type ClearFrame,
  type CommandPromptRead,
  type WatchedDialog,
  WardenCommandPrompts,
  WardenDialogWatch,
} from '../../../daemon/lib/index.ts';
import { wardenAsks } from '../../support/asks.ts';
import { testFingerprint as fingerprint } from '../../support/fingerprint.ts';
import { OwnerSink } from './owner-sink.ts';

/**
 * The prompt scenarios' world (screens-1, screens-2, screens-12): ONE Claude shell prompt on a fake pane drawn the way
 * Claude draws it (`tests/fixtures/permission-prompts/claude-2.1.281-bash.txt`), the REAL {@link WardenCommandPrompts}
 * over fake ports, driven through the REAL {@link WardenDialogWatch} the way `080-prompts.feature.ts` wires it (the real handback,
 * the real notice port and wait read over the Warden's agenda), with the owner sink reading the SAME Asks store the watch writes to:
 * a card the real handback path raised would be heard. Time is VIRTUAL: `nowMs` reads a clock only `sleep` moves, and the key and
 * nudge ports record it, so a scenario can say how long after a look began an answer went out. Copied and trimmed from
 * `command-prompt.test.ts` (the original still runs there), so a scenario file reads on its own.
 */

const PROMPT_ID = 'aaaaaaaaaaaaaaaa';
const QUESTION = 'Do you want to proceed?';

/** The pane Claude draws for a Bash prompt; `countdown` is the timer it prints in the question line. */
function paneOf(command: string, countdown?: string): string {
  return [
    '────────────────────────────────────────────────────────────────────────',
    ' Bash command',
    '',
    ...command.split('\n').map(line => `   ${line}`),
    '',
    ' This command requires approval',
    '',
    ` ${QUESTION}${countdown === undefined ? '' : ` (auto-refuse in ${countdown})`}`,
    ' ❯ 1. Yes',
    `   2. Yes, and don’t ask again for: ${command}`,
    '   3. No',
    '',
    ' Esc to cancel · Tab to amend',
  ].join('\n');
}

const IDLE: ClearFrame = { visible: '\n ❯ \n', blocking: false };

const watched = (): WatchedDialog => ({
  sessionId: 's1',
  name: 'builder',
  harness: 'claude',
  mode: 'auto',
  dialog: { id: PROMPT_ID, harness: 'claude', kind: 'permission' },
});

/** A key pressed, and to whom, and when (virtual ms). */
export interface PressedKey {
  readonly session: string;
  readonly key: FormKey;
  readonly at: number;
}

/** A nudge sent, and to whom, and when (virtual ms). */
export interface SentNudge {
  readonly session: string;
  readonly text: string;
  readonly at: number;
}

/** The session every scenario's prompt stands on. */
export const PROMPT_SESSION = 's1';

export interface PromptWorld {
  /** The command the ferret's own record holds; `undefined`: nobody could read it. */
  command: string | undefined;
  /** What the pane's countdown says now, when one is ticking. */
  countdown: string | undefined;
  /** The pane still shows the prompt (a key that took clears it). */
  up: boolean;
  /** Our key does not take: the prompt stays. */
  stuck: boolean;
}

/** What a key press or nudge went to, without the time: the shape a scenario compares. */
export const keysOf = (pressed: readonly PressedKey[]): { session: string; key: FormKey }[] =>
  pressed.map(({ session, key }) => ({ session, key }));
export const textsOf = (nudges: readonly SentNudge[]): { session: string; text: string }[] =>
  nudges.map(({ session, text }) => ({ session, text }));

/** One prompt, the real answering code over fake ports, and a sink to ask who the owner heard from. */
export function promptWorld(over: Partial<PromptWorld> = {}) {
  const world: PromptWorld = { command: 'ls -la', countdown: undefined, up: true, stuck: false, ...over };
  let memory: Record<string, readonly string[]> = {};
  const clock = { ms: 1_000_000 };
  const pressed: PressedKey[] = [];
  const nudges: SentNudge[] = [];
  const leads: string[] = [];
  const handed: { toTell: readonly WatchedDialog[]; pressed: number }[] = [];
  const frame = (): ClearFrame =>
    world.up ? { visible: paneOf(world.command ?? '', world.countdown), blocking: 'permission' } : IDLE;
  const read = (): CommandPromptRead => ({
    provenance: 'transcript',
    id: PROMPT_ID,
    tool: 'Bash',
    question: `${QUESTION}${world.countdown === undefined ? '' : ` (auto-refuse in ${world.countdown})`}`,
    ...(world.command === undefined ? {} : { command: world.command }),
    selected: 1,
    firstKind: 'allow',
  });
  const prompts = new WardenCommandPrompts({
    read: async () => read(),
    frame: async () => frame(),
    key: async (session, key, stillOn) => {
      if (!stillOn(frame())) return false;
      pressed.push({ session, key, at: clock.ms });
      if (!world.stuck) world.up = false;
      return true;
    },
    nudge: (session, text) => void nudges.push({ session, text, at: clock.ms }),
    fingerprint,
    screenState: async () => 'idle',
    sleep: async ms => {
      clock.ms += ms;
    },
    nowMs: () => clock.ms,
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    acted: () => undefined,
    record: () => undefined,
  });
  let began = clock.ms;
  const sink = new OwnerSink();
  const { asks } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  let watchMemory: Record<string, readonly string[]> = {};
  const watch = new WardenDialogWatch({
    dialogs: async () => ({ dialogs: world.up ? [watched()] : [], unreadable: [] }),
    memory: {
      read: async () => watchMemory,
      write: async next => {
        watchMemory = next;
      },
    },
    notices: agendaDialogNotices(agenda),
    wait: dialogWait(agenda),
    openNotices: async () => await agenda.openDialogNotices(),
    prompts: {
      handle: async (dialogs, unreadable) => {
        const result = await prompts.handle(dialogs, unreadable);
        handed.push(result);
        return result;
      },
    },
    episode: () => String(clock.ms),
    lead: async watchedDialog => {
      leads.push(watchedDialog.sessionId);
      return true;
    },
    record: () => undefined,
  });
  return {
    world,
    pressed,
    nudges,
    /** Every ferret the lead was told of (the one report a prompt that stands may make), by session. */
    leads,
    clock,
    memory: () => memory,
    /** The virtual instant the latest look began at. */
    began: () => began,
    /** One look through the real watch: what the prompt handler handed back to it, and the sink read from Asks afterwards. */
    look: async () => {
      began = clock.ms;
      handed.length = 0;
      sink.sweepStarted();
      try {
        await watch.look(true);
        return handed[0];
      } finally {
        sink.sweepEnded();
        await sink.fromAsks(asks, ['ferret:s1']);
      }
    },
    sink,
  };
}
