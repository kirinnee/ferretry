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

/** No open-ended prose or guessed key: these two trust screens, or the choice-free literal continuation only. */
export function mechanicalKeys(
  watched: WatchedDialog,
  frame: ClearFrame,
  folder?: string,
): readonly FormKey[] | undefined {
  if (frame.blocking !== 'dialog' || watched.harness === undefined) return undefined;
  const text = textOf(frame.visible);
  if (
    watched.dialog.kind === 'other' &&
    /^Press Enter to continue\.?$/u.test(text) &&
    (frame.dialog?.options ?? 0) === 0
  )
    return ['Enter'];
  if (watched.dialog.kind !== 'directory-trust' || folder === undefined) return undefined;
  return byRecordedHarness<readonly FormKey[] | undefined>(watched.harness, {
    claude: () => {
      const head = CLAUDE.replace('FOLDER', folder);
      if (text === head + '❯ No, exit Yes, I trust this folder Enter to confirm · Esc to cancel')
        return ['Down', 'Enter'];
      if (text === head + 'No, exit ❯ Yes, I trust this folder Enter to confirm · Esc to cancel') return ['Enter'];
      return undefined;
    },
    codex: () =>
      text ===
      CODEX.replace('FOLDER', folder) +
        '› 1. Trust and continue 2. Back to Agent Command Center enter continue · esc back'
        ? ['Enter']
        : undefined,
  });
}

export interface MechanicalPromptPorts {
  readonly memory: MachineMembersStore;
  frame(sessionId: string): Promise<ClearFrame | undefined>;
  read(sessionId: string): Promise<{ readonly id: string; readonly kind: string } | undefined>;
  /** The exact canonical current folder, only if Ferrets made it or Projects explicitly registered its repository. */
  folder(sessionId: string): Promise<string | undefined>;
  live(): Promise<readonly string[]>;
  screenState(sessionId: string): Promise<ScreenState>;
  readonly key: DialogClearPorts['key'];
}

/** A receipt is durable before the first key; a crash or failed key burns the attempt, never repeats it. */
export class MechanicalPrompts {
  private readonly serial = new SerialQueue();
  constructor(private readonly ports: MechanicalPromptPorts) {}

  clear(watched: readonly WatchedDialog[]): Promise<DialogClearResult> {
    return this.serial.run(async () => {
      const live = new Set(await this.ports.live());
      const memory = Object.fromEntries(Object.entries(await this.ports.memory.read()).filter(([id]) => live.has(id)));
      const toTell: WatchedDialog[] = [];
      let cleared = 0;
      for (const item of watched) {
        const result = await this.one(item, memory).catch(() => 'untouched' as const);
        if (result === 'untouched') toTell.push(item);
        if (result === 'cleared') cleared++;
      }
      return { toTell, cleared };
    });
  }

  private async one(
    item: WatchedDialog,
    memory: Record<string, readonly string[]>,
  ): Promise<'untouched' | 'held' | 'cleared'> {
    if (item.dialog.kind !== 'directory-trust' && item.dialog.kind !== 'other') return 'untouched';
    if (stateAllows(await this.ports.screenState(item.sessionId)) !== 'press') return 'held';
    const frame = await this.ports.frame(item.sessionId);
    if (frame?.launch === undefined) return 'untouched';
    const folder = item.dialog.kind === 'directory-trust' ? await this.ports.folder(item.sessionId) : undefined;
    const keys = mechanicalKeys(item, frame, folder);
    if (keys === undefined) return 'untouched';
    const receipt = [frame.launch, item.dialog.id];
    if (JSON.stringify(memory[item.sessionId]) === JSON.stringify(receipt)) return 'untouched';
    memory[item.sessionId] = receipt;
    await this.ports.memory.write(memory);
    for (const key of keys) {
      const matches = (fresh: ClearFrame) => mechanicalKeys(item, fresh, folder)?.[0] === key;
      const sent = await this.ports.key(item.sessionId, key, matches, {
        required: true,
        launch: frame.launch,
        confirm: async () => {
          if (stateAllows(await this.ports.screenState(item.sessionId)) !== 'press') return false;
          const current = await this.ports.read(item.sessionId);
          if (current?.id !== item.dialog.id || current.kind !== item.dialog.kind) return false;
          if (item.dialog.kind === 'directory-trust' && (await this.ports.folder(item.sessionId)) !== folder)
            return false;
          const fresh = await this.ports.frame(item.sessionId);
          return fresh !== undefined && fresh.launch === frame.launch && matches(fresh);
        },
      });
      if (!sent) return 'untouched';
    }
    return 'cleared';
  }
}
