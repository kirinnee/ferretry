/**
 * DIALOG WATCH: a ferret parked on a harness screen nobody pre-answered, told to its owner ONCE.
 *
 * ═══ WHY ═══
 *
 * Ferretry pre-answers every harness screen it can in the ferret's own home (folder trust, the bypass warning,
 * onboarding, notices — see docs/launch-settings.md). A screen it cannot pre-answer (an MCP server approval, a
 * hooks review, a settings error, an update, a sign-in, a screen this build has no name for) still stops the ferret
 * until somebody presses a key, and a ferret nobody is watching would sit there for hours. The ferret's own state
 * already carries the screen as data (`harnessDialog`); this is the Warden's one read of it.
 *
 * ═══ WHAT IT DOES ═══
 *
 * ONE notice per ferret per dialog EPISODE, never one per sweep, and never beside Conversation's: a wait has ONE raiser. Every look that
 * can read the truth CONVERGES on it, whatever the memory says: Conversation's own ask for THIS dialog is open (`asked`) -> the
 * Warden's ref is closed, by ref; it is not (`none`) and the dialog is still on screen -> the Warden's ref is raised, by ref, unless the
 * owner themselves closed it in this episode (`dismissed`, remembered for the episode: nothing raises it again, however the reads go). So a daemon that stopped between any two steps, or lost a memory write, is
 * put right by the next healthy look; the same look sweeps every open Warden dialog notice of the machine whose dialog is not on
 * screen (read from Asks, whether or not any dialog stands, never from the memory) and closes it. The memory only COUNTS looks that could not read the truth: one changes nothing, and the
 * {@link UNREADABLE_LOOKS}th in a row raises the notice (never silent beats a duplicate; the next healthy look closes it again). A
 * notice that cannot be closed keeps its episode in memory and is closed again on the next look.
 *
 * - An episode is one dialog (its id digests everything a person decides on, never where the cursor is) standing on
 *   one ferret. The same dialog on the same ferret on the next look is the same episode: nothing is raised again,
 *   however often the owner closes the notice.
 * - A look that sees no dialog does not end the episode at once — a redraw can hide the screen for a tick — it ends
 *   after {@link GONE_LOOKS} looks in a row. The notice is closed then, and a dialog that comes back is a new episode.
 * - A DIFFERENT dialog on the same ferret closes the old notice and opens a new one.
 * - The usage-limit dialog is NOT this module's: a spent login is the auto-move's (`auto-move.ts`).
 *
 * The Warden never answers a dialog. A notice tells the owner THAT a ferret waits on a dialog of some kind and to read
 * and choose in its terminal — never what the screen says: that is pane text, served only under `terminal.use`, and the
 * agenda it lands on carries no capability.
 *
 * Pure but for its ports.
 */
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { displayCallsign, harnessProductName, type RecordedFamily } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';

/** The key the episodes are kept under in the Warden's state file (not an agenda item: nothing is listed on it). */
export const DIALOG_WATCH_REF = 'warden:dialog-watch';

/** How many looks in a row must see no dialog before the episode is over. */
export const GONE_LOOKS = 2;

/** The dialog kind this module leaves to the auto-move: a login out of spend or usage. */
const USAGE_LIMIT = 'usage-limit';

/**
 * What the Warden reads of a dialog: WHICH one (id), WHERE (harness) and WHAT KIND (the dialog table's own constant).
 * Never the pane's words — a screen's title, body and row labels, or a tool prompt's command, path or URL, are served
 * only to a caller holding `terminal.use`, and a notice lands on the agenda, which carries no capability. The schema
 * STRIPS every other key, so pane text cannot reach a notice by construction.
 */
export const WatchedDialogSchema = z.object({
  id: z.string().min(1),
  harness: z.string().optional(),
  kind: z.string().min(1),
});
export type WatchedDialogWords = z.infer<typeof WatchedDialogSchema>;

/** What the harness's own command screen is, and no other: no rows to choose, no text read off it, and a key that closes it. */
const CommandScreenSchema = z.object({
  kind: z.literal('other'),
  body: z.undefined().optional(),
  options: z.array(z.unknown()).length(0),
  escape: z.string().min(1),
});

/** Whether this dialog is a screen a command of the harness opened (`/model`, `/config`): somebody asked for it, and nothing waits for a choice. */
export const isCommandScreen = (dialog: unknown): boolean => CommandScreenSchema.safeParse(dialog).success;

/** A tool-permission prompt (Ferrets' `permissionRequest`): only that it is one, and which. */
const WatchedPermissionSchema = z.object({
  id: z.string().min(1),
  harness: z.string().optional(),
  tool: z.string().min(1),
});

/**
 * A tool-permission prompt, said as a dialog (kind `permission`): it stops a ferret exactly as a screen does. Its tool,
 * command, question and rows are pane text and are dropped here. `undefined` when `permissionRequest` does not read
 * as a prompt.
 */
export function permissionAsDialog(permissionRequest: unknown): WatchedDialogWords | undefined {
  const read = WatchedPermissionSchema.safeParse(permissionRequest);
  if (!read.success) return undefined;
  const { id, harness } = read.data;
  return { id, ...(harness === undefined ? {} : { harness }), kind: 'permission' };
}

/** One ferret and the dialog it is parked on, as the Warden reads it. */
export interface WatchedDialog {
  readonly sessionId: string;
  readonly name: string;
  /**
   * The family of the ferret's REGISTERED harness key (family-table membership, exact), or none for a key the table has no
   * row for. Only this chooses a rule and a key: what the screen prints may confirm it and never replaces it.
   */
  readonly harness?: RecordedFamily;
  /** Whether the owner drives this ferret's terminal (Ferrets' own word for the session). Absent: not known, read as interactive. */
  readonly mode?: 'auto' | 'interactive';
  readonly dialog: WatchedDialogWords;
  /** The dialog is a screen a command of the harness opened ({@link isCommandScreen}). */
  readonly commandScreen?: true;
  /**
   * The REQUEST this prompt is, where there is one: the transcript's own tool-use id, set by the command-prompt handler on a prompt it
   * handed back. The dialog id is only a digest of what the pane shows, so two prompts with the same words share it; a request id does
   * not repeat. Absent: the dialog id is the only identity there is.
   */
  readonly requestId?: string;
}

/** The ref a dialog's notice stands under on its ferret's board: one per dialog. */
export const dialogNoticeRef = (dialogId: string): string => `warden-dialog:${dialogId}`;

/** Who a notice says waits when the ferret has no name a person knows (its name is its own id): never the id. */
const UNNAMED = 'A ferret';

/** The ferret's name in the form a person reads (`derron` is "Derron"), or {@link UNNAMED} when its name is its id. */
const whoOf = (watched: WatchedDialog): string =>
  watched.name === watched.sessionId ? UNNAMED : displayCallsign(watched.name.trim()) || UNNAMED;

/** What one notice says. */
export interface DialogNotice {
  readonly sessionId: string;
  readonly dialogId: string;
  readonly ref: string;
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly context: string;
}

/** A dialog kind is a constant of the dialog table: a plain lowercase slug, or the notice says `other`. */
const KIND_SLUG = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The notice for one dialog: FIXED words only — the ferret, the screen kind, the program, and that its terminal holds
 * the screen. It carries no pane text (see {@link WatchedDialogSchema}); the notice stands on the ferret's own board
 * (`ref.ferret`), which is the link to the ferret and its terminal. The title says who waits (`subject` is the title); the
 * first line of `why` says what to do; the kind and the program are details. The first `context` line is ``Screen: `<kind>` ``:
 * `isTeachable` reads it.
 */
export function dialogNotice(watched: WatchedDialog): DialogNotice {
  const { dialog, sessionId } = watched;
  const name = ferretInTitle(whoOf(watched));
  const program = dialog.harness === undefined ? 'its program' : harnessProductName(dialog.harness);
  const kind = KIND_SLUG.test(dialog.kind) ? dialog.kind : 'other';
  return {
    sessionId,
    dialogId: dialog.id,
    ref: dialogNoticeRef(dialog.id),
    subject: `${name} is waiting for ${kind === 'permission' ? 'permission' : 'your choice'}`,
    why: `${name} is stopped on a screen. Open its terminal, read it and choose.`,
    howToResolve: 'Open the ferret’s terminal, read the screen and choose.',
    context: [
      `Screen: \`${kind}\``,
      `Program: ${program}`,
      'Ferretry never chooses for you.',
      'This notice closes itself when the screen is gone.',
    ].join('\n'),
  };
}

/**
 * What the Warden remembers per ferret: the dialog it told the owner about and how many looks in a row have missed it.
 * Kept as `[dialogId, misses]` in the machine-members store, keyed by session id.
 */
export type DialogEpisodes = Readonly<Record<string, readonly string[]>>;

/** The plan for one look. */
export interface DialogPlan {
  /** Dialogs whose episode is new: raise their notice. */
  readonly raise: readonly WatchedDialog[];
  /** Prompts of an autonomous ferret whose episode is new: recorded, and never carded (see {@link isPromptWithoutCard}). */
  readonly held: readonly WatchedDialog[];
  /** Held prompts that have now stood for {@link PROMPT_STANDING_LOOKS} looks and whose lead has not been told: tell it, once. */
  readonly persistent: readonly { readonly watched: WatchedDialog; readonly episode: string }[];
  /** Refs to close on this look because Conversation's ask for the dialog stands, whatever the memory says (closing none is a no-op). */
  readonly resolve: readonly { readonly sessionId: string; readonly dialogId: string }[];
  /** Episodes that ended (the dialog is gone for good or another stands): close their notices. */
  readonly clear: readonly { readonly sessionId: string; readonly dialogId: string }[];
  /** The memory after this look, once the raises and clears land. */
  readonly next: DialogEpisodes;
}

/** Which dialogs are the Warden's to tell: every one but the usage limit. */
const dialogsToTell = (dialogs: readonly WatchedDialog[]): readonly WatchedDialog[] =>
  dialogs.filter(each => each.dialog.kind !== USAGE_LIMIT);

/** The third memory field of an episode that stands without a notice. */
const NO_CARD = 'no-card';
/** How many looks in a row may fail to read the truth about a dialog's wait before the Warden raises its own notice (one never does). */
export const UNREADABLE_LOOKS = 2;
/** The fourth memory field of a card episode the owner closed the notice of: no look of this episode raises it again. */
const DISMISSED = 'dismissed';
/** Whether an episode's entry stands for a raised notice (a held prompt has none). */
const hasCard = (entry: readonly string[]): boolean => entry[2] !== NO_CARD;

/**
 * What one look READ of a dialog's wait, two independent facts: what the Warden's own notice for it is (`notice`: `open`, `dismissed` by
 * the owner, or `none`: never raised, or closed by the Warden itself), and whether Conversation's ask for THIS dialog is open (`asked`;
 * `undefined`: that read failed). The notice is read by its own key, so a failed ask read cannot hide an owner's dismissal.
 */
export interface WaitRead {
  readonly asked: boolean | undefined;
  readonly notice: 'open' | 'dismissed' | 'none';
}

/** One open Warden dialog notice: the ferret it stands on and the dialog it is for. */
export interface OpenNotice {
  readonly sessionId: string;
  readonly dialogId: string;
}

/** The sixth: the ferret's lead report for this standing prompt was QUEUED in the lead-only outbox (which then retries its delivery). */
const LEAD_TOLD = 'lead-told';

/** How many looks in a row a held prompt may stand before a report for its lead is queued (three 10-second looks: it is not being answered). */
export const PROMPT_STANDING_LOOKS = 3;

/**
 * A held entry as the next look keeps it: [dialog id, misses, 'no-card', looks, episode, 'lead-told' or '-', request id?]. The EPISODE is a
 * token minted when the prompt first stood; a different REQUEST id under the very same dialog id (the same words, a new call) starts a new
 * episode, so a new prompt with the same words is a new incident, never the old one's receipt.
 */
const heldEntry = (
  id: string,
  misses: string,
  looks: number,
  episode: string,
  told: boolean,
  requestId?: string,
): readonly string[] => [
  id,
  misses,
  NO_CARD,
  String(looks),
  episode,
  told ? LEAD_TOLD : '-',
  ...(requestId === undefined ? [] : [requestId]),
];

/**
 * A tool-permission prompt of an AUTONOMOUS ferret never makes a card (design: "Prompts make no cards at all now"): Warden
 * answers it (Yes if safe, else Esc and a hint), and one it could not answer is in the log, not on the owner's list. A prompt of
 * a ferret the owner drives, or of one not known to be autonomous, still stands as the one notice it always was.
 */
const isPromptWithoutCard = (watched: WatchedDialog): boolean =>
  watched.dialog.kind === 'permission' && watched.mode === 'auto';

/** What to do this look: which notices to raise, which to close, and the memory that stands without them. */
export function planDialogNotices(input: {
  readonly dialogs: readonly WatchedDialog[];
  readonly memory: DialogEpisodes;
  /** Mints the token of a new held episode. Absent: a fixed one (a plan that never tells a lead needs none). */
  readonly mint?: () => string;
  /** What the look read of each ferret's standing dialog. A ferret that is absent could not be read (or has no card to read for). */
  readonly waits?: ReadonlyMap<string, WaitRead>;
  /** Every OPEN Warden dialog notice on the machine, read from Asks (absent: not read, nothing is swept). */
  readonly open?: readonly OpenNotice[];
  /** The ferrets whose prompt could not be read this look: their notices are not swept. */
  readonly unreadable?: readonly string[];
}): DialogPlan {
  const waits = input.waits ?? new Map<string, WaitRead>();
  const standing = new Map(dialogsToTell(input.dialogs).map(each => [each.sessionId, each]));
  const raise: WatchedDialog[] = [];
  const held: WatchedDialog[] = [];
  const persistent: { watched: WatchedDialog; episode: string }[] = [];
  const clear: { sessionId: string; dialogId: string }[] = [];
  const resolve: { sessionId: string; dialogId: string }[] = [];
  const next: Record<string, readonly string[]> = {};
  /** The one decision for a card-worthy dialog, from what was read of its wait (`entry`: this dialog's episode, when one is remembered). */
  const converge = (watched: WatchedDialog, entry: readonly string[] | undefined): void => {
    const { sessionId, dialog } = watched;
    const read = waits.get(sessionId);
    const dismissed = entry?.[3] === DISMISSED || (read?.notice === 'dismissed' && entry !== undefined);
    if (read?.asked === true) resolve.push({ sessionId, dialogId: dialog.id });
    if (dismissed) next[sessionId] = [dialog.id, '0', '0', DISMISSED];
    else if (read?.asked === true || read?.notice === 'open')
      next[sessionId] = [dialog.id, '0']; // an item stands, whoever's
    else if (read === undefined || read.asked === undefined) {
      // The ask could not be read (and no notice of ours stands): one look changes nothing, the second in a row (or a first with nothing remembered) never leaves the wait silent.
      const unreadable = entry === undefined ? UNREADABLE_LOOKS : Number(entry[2] ?? '0') + 1;
      if (unreadable >= UNREADABLE_LOOKS) raise.push(watched);
      else next[sessionId] = [dialog.id, '0', String(unreadable)];
    } else raise.push(watched); // 'none', or the owner closed an earlier episode's notice: this one has none
  };
  for (const [sessionId, entry] of Object.entries(input.memory)) {
    const told = entry[0];
    if (told === undefined) continue;
    const now = standing.get(sessionId);
    if (now?.dialog.id === told) {
      if (entry[2] !== NO_CARD) converge(now, entry);
      else if (now.requestId !== undefined && entry[6] !== undefined && now.requestId !== entry[6]) {
        // The same words, but ANOTHER request: the old prompt was replaced between looks. A new episode, not told of yet.
        held.push(now);
        next[sessionId] = heldEntry(told, '0', 1, input.mint?.() ?? `${told}:${now.requestId}`, false, now.requestId);
      } else {
        const looks = Number(entry[3] ?? '1') + 1;
        const wasTold = entry[5] === LEAD_TOLD;
        const episode = entry[4] ?? told;
        next[sessionId] = heldEntry(told, '0', looks, episode, wasTold, now.requestId ?? entry[6]);
        if (looks >= PROMPT_STANDING_LOOKS && !wasTold) persistent.push({ watched: now, episode });
      }
      continue;
    }
    if (now !== undefined) {
      // Another dialog: the old episode is over.
      if (hasCard(entry)) clear.push({ sessionId, dialogId: told });
      continue;
    }
    const misses = Number(entry[1] ?? '0') + 1;
    if (misses < GONE_LOOKS)
      next[sessionId] =
        entry[2] === NO_CARD
          ? heldEntry(told, String(misses), Number(entry[3] ?? '1'), entry[4] ?? told, entry[5] === LEAD_TOLD, entry[6])
          : entry[3] === DISMISSED
            ? [told, String(misses), '0', DISMISSED]
            : [told, String(misses)];
    else if (hasCard(entry)) clear.push({ sessionId, dialogId: told });
  }
  for (const [sessionId, watched] of standing) {
    const told = input.memory[sessionId]?.[0];
    if (told === watched.dialog.id) continue;
    if (isPromptWithoutCard(watched)) {
      held.push(watched);
      next[sessionId] = heldEntry(
        watched.dialog.id,
        '0',
        1,
        input.mint?.() ?? watched.dialog.id,
        false,
        watched.requestId,
      );
    } else converge(watched, undefined);
  }
  // The orphan sweep: every open notice whose dialog is not on screen is closed, whatever the memory says. Not swept: a ferret whose prompt
  // could not be read, one whose card-worthy dialog stands but whose wait could not be read, and an episode the memory still holds
  // for a dialog that is gone (its own looks tolerate a redraw, then close it).
  const unreadable = new Set(input.unreadable ?? []);
  for (const { sessionId, dialogId } of input.open ?? []) {
    const now = standing.get(sessionId);
    if (unreadable.has(sessionId) || now?.dialog.id === dialogId) continue;
    if (now !== undefined && !isPromptWithoutCard(now) && waits.get(sessionId) === undefined) continue;
    if (now === undefined && input.memory[sessionId]?.[0] === dialogId) continue;
    if (!clear.some(each => each.sessionId === sessionId && each.dialogId === dialogId))
      clear.push({ sessionId, dialogId });
  }
  return { raise, held, persistent, resolve, clear, next };
}

/** What the Warden's agenda does for this module. */
export interface DialogNoticePort {
  /** Raise one notice; `rejected` when the agenda refused it (the next look tries again). */
  raise(notice: DialogNotice): Promise<'created' | 'unchanged' | 'rejected'>;
  /** Close a notice the episode that raised it is over. */
  clear(sessionId: string, ref: string): Promise<void>;
}

/** Every ferret parked on a dialog, and the ferrets whose prompt could not be read at all this look (not the same as "no prompt"). */
export interface DialogInventory {
  readonly dialogs: readonly WatchedDialog[];
  readonly unreadable: readonly string[];
}

export interface DialogWatchPorts {
  /** Fresh connectivity check at the act boundary; unknown preserves the existing behavior. */
  offlineNow?(): Promise<boolean>;
  /** Every ferret that is parked on a dialog right now. Throws when it cannot be read. */
  dialogs(): Promise<DialogInventory>;
  readonly memory: MachineMembersStore;
  readonly notices: DialogNoticePort;
  /** Leaves the screens a rule knows how to leave, before the owner is told of anything (`dialog-clear.ts`). Absent: none is. */
  readonly clear?: {
    clear(
      dialogs: readonly WatchedDialog[],
      standing?: readonly WatchedDialog[],
      unreadable?: readonly string[],
    ): Promise<{ readonly toTell: readonly WatchedDialog[] }>;
  };
  /** Answers the shell-command prompts the rules judge, after the clear and before the owner is told of anything (`command-prompt.ts`). */
  readonly prompts?: {
    handle(
      dialogs: readonly WatchedDialog[],
      unreadable?: readonly string[],
    ): Promise<{ readonly toTell: readonly WatchedDialog[] }>;
  };
  /**
   * QUEUES a report for the ferret's LEAD (never an owner card) that a prompt of an autonomous ferret has stood unanswered and Warden
   * cannot answer it. `true` means only that the lead-only outbox accepted it: delivery is the outbox's, tried again at a bounded pace
   * and recorded as unheard when it never lands. `false`: it was not queued (tried again next look). Absent: nobody is told (the log
   * still says so).
   */
  readonly lead?: (watched: WatchedDialog, episode: string) => Promise<boolean>;
  /**
   * Reads the truth about one dialog's wait ({@link WaitRead}) from Asks. THROWS when it cannot be read. Absent: the memory is
   * taken for the truth (a dialog it holds an episode for has its notice open; any other has none).
   */
  readonly wait?: (watched: WatchedDialog) => Promise<WaitRead>;
  /**
   * Every open Warden dialog notice on the machine, read from Asks by the key prefix. THROWS when it cannot be read: nothing is swept on that
   * look. Absent: the notices the memory holds.
   */
  readonly openNotices?: () => Promise<readonly OpenNotice[]>;
  /** Mints the token of a new held episode (the clock's instant). Absent: the dialog id stands in. */
  readonly episode?: () => string;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

/** The look: read the dialogs, plan, write the notices, remember. One at a time. */
export class WardenDialogWatch {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: DialogWatchPorts) {}

  /** A fresh connectivity answer: only a definite "offline" is true. */
  private async down(): Promise<boolean> {
    return (await this.ports.offlineNow?.().catch(() => false)) === true;
  }

  /** What each card-worthy dialog's wait reads as: a ferret whose wait could not be read is left out (unknown). */
  private async readWaits(
    enabled: boolean,
    dialogs: readonly WatchedDialog[],
    memory: DialogEpisodes,
  ): Promise<ReadonlyMap<string, WaitRead>> {
    const waits = new Map<string, WaitRead>();
    if (!enabled) return waits;
    const read =
      this.ports.wait ??
      (async (each: WatchedDialog): Promise<WaitRead> => ({
        asked: false,
        notice: memory[each.sessionId]?.[0] === each.dialog.id ? 'open' : 'none',
      }));
    for (const watched of dialogsToTell(dialogs).filter(each => !isPromptWithoutCard(each))) {
      try {
        waits.set(watched.sessionId, await read(watched));
      } catch (error) {
        this.ports.record('fleet.warden_dialog_wait_unreadable', {
          sessionId: watched.sessionId,
          reason: String(error).slice(0, 200),
        });
      }
    }
    return waits;
  }

  /** Every open Warden dialog notice, or `undefined` when they cannot be read (nothing is swept on that look). */
  private async readOpenNotices(memory: DialogEpisodes): Promise<readonly OpenNotice[] | undefined> {
    try {
      if (this.ports.openNotices !== undefined) return await this.ports.openNotices();
      return Object.entries(memory).flatMap(([sessionId, entry]) =>
        entry[0] !== undefined && hasCard(entry) ? [{ sessionId, dialogId: entry[0] }] : [],
      );
    } catch (error) {
      this.ports.record('fleet.warden_dialog_notices_unreadable', { reason: String(error).slice(0, 200) });
      return undefined;
    }
  }

  /** `enabled` false (the Warden is off): nothing is raised, and what stands is closed. */
  look(enabled: boolean): Promise<DialogPlan | undefined> {
    return this.queue.run(async () => {
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return undefined;
      const memory = await this.ports.memory.read();
      let dialogs: readonly WatchedDialog[];
      let unreadable: readonly string[] = [];
      try {
        const inventory = enabled ? await this.ports.dialogs() : { dialogs: [], unreadable: [] };
        dialogs = inventory.dialogs;
        unreadable = inventory.unreadable;
      } catch (error) {
        // An unreadable fleet proves nothing: no episode starts or ends on it.
        this.ports.record('fleet.warden_dialog_unreadable', { reason: String(error).slice(0, 200) });
        return undefined;
      }
      // A screen a rule cleared is not the owner's to hear about; one whose keys failed, or no rule fits, still is.
      if (enabled && this.ports.clear !== undefined) {
        try {
          // The ferrets whose screen could not be read are named: a failed read proves nothing, so it ends no receipt.
          dialogs = (await this.ports.clear.clear(dialogs, dialogs, unreadable)).toTell;
        } catch (error) {
          this.ports.record('fleet.warden_dialog_clear_unavailable', { reason: String(error).slice(0, 200) });
        }
      }
      // A shell-command prompt is answered, never carded: what it hands back is a prompt it may not answer.
      if (enabled && this.ports.prompts !== undefined) {
        try {
          dialogs = (await this.ports.prompts.handle(dialogs, unreadable)).toTell;
        } catch (error) {
          this.ports.record('fleet.warden_command_prompt_unavailable', { reason: String(error).slice(0, 200) });
        }
      }
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return undefined;
      const waits = await this.readWaits(enabled, dialogs, memory);
      const open = await this.readOpenNotices(memory);
      // The last read of this look can be the one that finds the link gone: nothing is recorded or raised on it.
      if (await this.down()) return undefined;
      const plan = planDialogNotices({
        dialogs,
        memory,
        waits,
        ...(open === undefined ? {} : { open }),
        unreadable,
        ...(this.ports.episode === undefined ? {} : { mint: this.ports.episode }),
      });
      const next: Record<string, readonly string[]> = { ...plan.next };
      // What this look has COMPLETED, as the memory would hold it: an outage that stops later work still keeps every receipt of work already done.
      const receipt: Record<string, readonly string[]> = { ...memory };
      const settle = (sessionId: string, entry: readonly string[] | undefined): void => {
        if (entry === undefined) delete receipt[sessionId];
        else receipt[sessionId] = entry;
      };
      // A notice that could not be closed keeps its episode in memory and blocks a new one for that ferret: the next look closes it again.
      const stuck = new Set<string>();
      const close = async (sessionId: string, dialogId: string, say: boolean): Promise<void> => {
        try {
          await this.ports.notices.clear(sessionId, dialogNoticeRef(dialogId));
          settle(sessionId, plan.next[sessionId]);
          if (say) this.ports.record('fleet.warden_dialog_cleared', { sessionId, dialogId });
        } catch (error) {
          stuck.add(sessionId);
          this.ports.record('fleet.warden_dialog_clear_failed', { sessionId, reason: String(error).slice(0, 200) });
        }
      };
      /** The link went down mid-look: the unstarted work is skipped and what is completed keeps its receipt. */
      const stop = async (): Promise<undefined> => {
        if (JSON.stringify(receipt) !== JSON.stringify(memory)) await this.ports.memory.write(receipt);
        return undefined;
      };
      for (const { sessionId, dialogId } of plan.clear) {
        if (await this.down()) return stop();
        await close(sessionId, dialogId, true);
      }
      for (const { sessionId, dialogId } of plan.resolve) {
        if (await this.down()) return stop();
        await close(sessionId, dialogId, false);
      }
      for (const sessionId of stuck) {
        const was = memory[sessionId];
        if (was === undefined) delete next[sessionId];
        else next[sessionId] = was;
        settle(sessionId, was);
      }
      for (const watched of plan.held) {
        if (await this.down()) return stop();
        this.ports.record('fleet.warden_prompt_unanswered', {
          sessionId: watched.sessionId,
          dialogId: watched.dialog.id,
        });
        settle(watched.sessionId, next[watched.sessionId]);
      }
      for (const { watched, episode } of plan.persistent) {
        if (await this.down()) return stop();
        const told = await this.ports.lead?.(watched, episode).catch(() => false);
        const kept = next[watched.sessionId];
        if (told === true && kept !== undefined) {
          next[watched.sessionId] = kept.map((field, at) => (at === 5 ? LEAD_TOLD : field));
          settle(watched.sessionId, next[watched.sessionId]);
          this.ports.record('fleet.warden_prompt_lead_told', {
            sessionId: watched.sessionId,
            dialogId: watched.dialog.id,
          });
        }
        // Not told (no way to, or it failed): kept as it stood, so the next look tries again.
        else
          this.ports.record('fleet.warden_prompt_lead_untold', {
            sessionId: watched.sessionId,
            dialogId: watched.dialog.id,
          });
      }
      for (const watched of plan.raise) {
        if (stuck.has(watched.sessionId)) continue;
        if (await this.down()) return stop();
        const written = await this.ports.notices.raise(dialogNotice(watched));
        if (written === 'rejected') {
          this.ports.record('fleet.warden_dialog_notice_failed', { sessionId: watched.sessionId });
          continue;
        }
        next[watched.sessionId] = [watched.dialog.id, '0'];
        settle(watched.sessionId, next[watched.sessionId]);
        if (written === 'created')
          this.ports.record('fleet.warden_dialog_raised', {
            sessionId: watched.sessionId,
            dialogId: watched.dialog.id,
            kind: watched.dialog.kind,
          });
      }
      // Every act of this look is done: its memory is written even if the link dropped meanwhile, or the done acts would be done again.
      if (JSON.stringify(next) !== JSON.stringify(memory)) await this.ports.memory.write(next);
      return plan;
    });
  }
}
