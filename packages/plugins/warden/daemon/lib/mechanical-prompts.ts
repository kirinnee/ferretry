import { byRecordedHarness, type FormKey } from '@ferretry/core-ferrets/contract';
import type { ClearFrame, DialogClearPorts, DialogClearResult } from './dialog-clear.ts';
import type { WatchedDialog } from './dialog-watch.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import { stateAllows, type ScreenState } from './interactive-gate.ts';

/** Exact known wording, allowing only the harness's line wrapping and outer box rule to vary. */
const textOf = (text: string): string =>
  text
    .replace(/^[ \t]*[─━]{20,}[ \t]*$/gmu, '')
    .trim()
    .replace(/\s+/gu, ' ');
const CLAUDE =
  "Accessing workspace: FOLDER Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this folder first. Claude Code'll be able to read, edit, and execute files here. Security guide ";
const CODEX =
  'Folder access FOLDER Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved. ';

/**
 * No open-ended prose or guessed key: these two folder-trust screens only. The folder is compared literally: one the outer
 * whitespace folding would change never matches the folded pane, and it is put in by function so no `$` in it is read as a pattern.
 */
export function mechanicalKeys(
  watched: WatchedDialog,
  frame: ClearFrame,
  folder?: string,
): readonly FormKey[] | undefined {
  if (frame.blocking !== 'dialog' || watched.harness === undefined) return undefined;
  if (watched.dialog.kind !== 'directory-trust' || folder === undefined) return undefined;
  const text = textOf(frame.visible);
  return byRecordedHarness<readonly FormKey[] | undefined>(watched.harness, {
    claude: () => {
      const head = CLAUDE.replace('FOLDER', () => folder);
      if (text === head + '❯ No, exit Yes, I trust this folder Enter to confirm · Esc to cancel')
        return ['Down', 'Enter'];
      if (text === head + 'No, exit ❯ Yes, I trust this folder Enter to confirm · Esc to cancel') return ['Enter'];
      return undefined;
    },
    codex: () =>
      text ===
      CODEX.replace('FOLDER', () => folder) +
        '› 1. Trust and continue 2. Back to Agent Command Center enter continue · esc back'
        ? ['Enter']
        : undefined,
  });
}

export interface MechanicalPromptPorts {
  /** Fresh connectivity check at the act boundary; unknown preserves the existing behavior. */
  offlineNow?(): Promise<boolean>;
  /** The shared connectivity verdict read synchronously, at its true age: no probe, no I/O inside the key's confirmation budget. Unknown is false. */
  offlineKnown?(): boolean;
  readonly memory: MachineMembersStore;
  frame(sessionId: string): Promise<ClearFrame | undefined>;
  read(sessionId: string): Promise<{ readonly id: string; readonly kind: string } | undefined>;
  /** The exact canonical current folder, only if Ferrets made it or Projects explicitly registered its repository. */
  folder(sessionId: string): Promise<string | undefined>;
  live(): Promise<readonly string[]>;
  screenState(sessionId: string): Promise<ScreenState>;
  readonly key: DialogClearPorts['key'];
  /** Warden Activity: ONE line per trusted folder, called once after the LAST key went (never when a key was not sent). */
  readonly acted: DialogClearPorts['acted'];
  sleep(ms: number): Promise<void>;
}

/** After Claude's Down the screen is redrawn; Enter waits for it, polling at most this long. */
const REDRAW_POLLS = 10;
const REDRAW_MS = 100;

/**
 * Each key is receipted durably before it is sent. A crash or failed key burns that key; an offline refusal restores its receipt.
 * A prompt whose id CHANGES after the Down (the screen redrawn as a new dialog) is a new prompt: it can take one more Enter, and only
 * on a frame re-verified inside the conditional key to be exactly the recorded Yes screen.
 */
export class MechanicalPrompts {
  private readonly serial = new SerialQueue();
  constructor(private readonly ports: MechanicalPromptPorts) {}

  clear(watched: readonly WatchedDialog[]): Promise<DialogClearResult> {
    return this.serial.run(async () => {
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return { toTell: watched, cleared: 0 };
      // A roster that cannot be read presses nothing: every dialog goes back, so the base clear and the notice path still run.
      const roster = await this.ports.live().catch(() => undefined);
      if (roster === undefined) return { toTell: [...watched], cleared: 0 };
      const live = new Set(roster);
      const stored = await this.ports.memory.read();
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return { toTell: watched, cleared: 0 };
      const memory = Object.fromEntries(Object.entries(stored).filter(([id]) => live.has(id)));
      // Receipts of ended launches go whenever a complete live roster was read, not only when another key is pressed.
      if (Object.keys(memory).length !== Object.keys(stored).length) await this.ports.memory.write(memory);
      const toTell: WatchedDialog[] = [];
      let cleared = 0;
      for (const item of watched) {
        const result = await this.one(item, memory).catch(() => 'untouched' as const);
        if (result !== 'cleared') toTell.push(item);
        if (result === 'cleared') cleared++;
      }
      return { toTell, cleared };
    });
  }

  private async one(
    item: WatchedDialog,
    memory: Record<string, readonly string[]>,
  ): Promise<'untouched' | 'held' | 'cleared'> {
    // Autonomous ferrets only: an owner's own ferret keeps its notice, whatever the screen.
    if (item.dialog.kind !== 'directory-trust' || item.mode !== 'auto') return 'untouched';
    if (stateAllows(await this.ports.screenState(item.sessionId)) !== 'press') return 'held';
    const frame = await this.ports.frame(item.sessionId);
    if (frame?.launch === undefined) return 'untouched';
    const folder = await this.ports.folder(item.sessionId);
    const keys = mechanicalKeys(item, frame, folder);
    if (keys === undefined) return 'untouched';
    const receipt = [frame.launch, item.dialog.id];
    if (JSON.stringify(memory[item.sessionId]) === JSON.stringify(receipt)) return 'untouched';
    // A completed Down is a receipt for that key only. Resume only the same launch's recorded Yes row.
    const previous = memory[item.sessionId];
    if (JSON.stringify(previous) === JSON.stringify([...receipt, 'Down']) && keys[0] !== 'Enter') return 'untouched';
    for (const [index, key] of keys.entries()) {
      // The redraw after a Down is waited for (bounded), then the key is checked again inside keyOnly.
      if (index > 0 && !(await this.redrawn(item, folder, key))) return 'untouched';
      // Probes can take six seconds: warm them before Ferrets starts its two-second confirmation budget.
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'untouched';
      const earlier = memory[item.sessionId];
      memory[item.sessionId] = key === 'Down' ? [...receipt, 'Down'] : receipt;
      await this.ports.memory.write(memory);
      let offline = false;
      const matches = (fresh: ClearFrame) => mechanicalKeys(item, fresh, folder)?.[0] === key;
      const sent = await this.ports.key(item.sessionId, key, matches, {
        required: true,
        launch: frame.launch,
        confirm: async () => {
          if (stateAllows(await this.ports.screenState(item.sessionId)) !== 'press') return false;
          const current = await this.ports.read(item.sessionId);
          if (current?.id !== item.dialog.id || current.kind !== item.dialog.kind) return false;
          if ((await this.ports.folder(item.sessionId)) !== folder) return false;
          const fresh = await this.ports.frame(item.sessionId);
          if (this.ports.offlineKnown?.() === true) {
            offline = true;
            return false;
          }
          return fresh !== undefined && fresh.launch === frame.launch && matches(fresh);
        },
      });
      if (!sent) {
        if (offline) {
          if (earlier === undefined) delete memory[item.sessionId];
          else memory[item.sessionId] = earlier;
          await this.ports.memory.write(memory);
        } else {
          // A failed key with no outage still burns the attempt, as it did before.
          memory[item.sessionId] = receipt;
          await this.ports.memory.write(memory);
        }
        return 'untouched';
      }
    }
    this.ports.acted(
      item.sessionId,
      'dismiss_dialog',
      'done',
      `Trusted the project folder on a ${item.harness ?? 'harness'} trust screen (a folder registered as a project).`,
    );
    return 'cleared';
  }

  /** Whether the pane now plans exactly this key first, polling up to a second. */
  private async redrawn(item: WatchedDialog, folder: string | undefined, key: FormKey): Promise<boolean> {
    for (let poll = 0; poll < REDRAW_POLLS; poll++) {
      const fresh = await this.ports.frame(item.sessionId);
      if (fresh !== undefined && mechanicalKeys(item, fresh, folder)?.[0] === key) return true;
      await this.ports.sleep(REDRAW_MS);
    }
    return false;
  }
}
