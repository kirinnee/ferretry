import type { FormKey } from '@ferretry/core-ferrets/contract';
import {
  type ClearFrame,
  type CommandPromptRead,
  type WatchedDialog,
  WardenCommandPrompts,
} from '../../../daemon/lib/index.ts';
import { wardenAsks } from '../../support/asks.ts';
import { testFingerprint as fingerprint } from '../../support/fingerprint.ts';
import { OwnerSink } from './owner-sink.ts';

/**
 * The prompt scenarios' world (screens-1, screens-2, screens-12): ONE Claude shell prompt on a fake pane drawn the way
 * Claude draws it (`tests/fixtures/permission-prompts/claude-2.1.281-bash.txt`), the REAL {@link WardenCommandPrompts}
 * over fake ports, and the owner sink read from a real Asks store after the act. Copied and trimmed from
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

/** One prompt, the real answering code over fake ports, and a sink to ask who the owner heard from. */
export function promptWorld(over: Partial<PromptWorld> = {}) {
  const world: PromptWorld = { command: 'ls -la', countdown: undefined, up: true, stuck: false, ...over };
  let memory: Record<string, readonly string[]> = {};
  const pressed: FormKey[] = [];
  const nudges: string[] = [];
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
    key: async (_session, key, stillOn) => {
      if (!stillOn(frame())) return false;
      pressed.push(key);
      if (!world.stuck) world.up = false;
      return true;
    },
    nudge: (_session, text) => void nudges.push(text),
    fingerprint,
    screenState: async () => 'idle',
    sleep: async () => undefined,
    nowMs: () => 1_000_000,
    memory: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    acted: () => undefined,
    record: () => undefined,
  });
  const sink = new OwnerSink();
  const { asks } = wardenAsks();
  return {
    world,
    pressed,
    nudges,
    memory: () => memory,
    /** One look at the prompt: what it handed back, and the sink read from Asks afterwards (no card may have been raised). */
    look: async () => {
      sink.sweepStarted();
      try {
        return await prompts.handle([watched()]);
      } finally {
        sink.sweepEnded();
        await sink.fromAsks(asks, ['ferret:s1']);
      }
    },
    sink,
  };
}
