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
 * ONE notice per ferret per dialog EPISODE, never one per sweep, and never beside Conversation's: a wait has ONE raiser. While
 * Conversation's own ask for THIS dialog is open (the `asked` port: tied to the dialog, not to the ferret) the owner already has
 * that item, so this raises none and closes one it raised before the ask appeared. Only a DEFINITE read changes the decision: one
 * look that cannot read the ask changes nothing (a notice stays, a deferral stays), but a deferral whose ask stays unreadable for
 * {@link UNREADABLE_LOOKS} looks in a row raises the notice, and with nothing decided yet the notice is raised at once, so a wait is
 * never silent. A notice that cannot be closed is kept in memory and closed again on the next look; while an ask stands its
 * ref is closed on every look whatever the memory says, so a daemon that stopped between a raise and the memory write heals.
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
import { displayCallsign, harnessProductName, type RecordedFamily } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { clipAtWord, MAX_AGENDA_DETAIL_LENGTH, MAX_AGENDA_SUBJECT_LENGTH } from './protocol.ts';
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
 * The notice for one dialog: FIXED words only — the ferret, the dialog kind, the harness, and that its terminal holds
 * the screen. It carries no pane text (see {@link WatchedDialogSchema}); the notice stands on the ferret's own board
 * (`ref.ferret`), which is the link to the ferret and its terminal.
 */
export function dialogNotice(watched: WatchedDialog): DialogNotice {
  const { dialog, sessionId } = watched;
  const name = whoOf(watched);
  const harness = dialog.harness === undefined ? 'its harness' : harnessProductName(dialog.harness);
  const kind = KIND_SLUG.test(dialog.kind) ? dialog.kind : 'other';
  const said = `${name} is waiting on a ${kind} prompt in ${harness}`;
  return {
    sessionId,
    dialogId: dialog.id,
    ref: dialogNoticeRef(dialog.id),
    subject: clipAtWord(said, MAX_AGENDA_SUBJECT_LENGTH),
    why: clipAtWord(`${said}; open its terminal to read and choose.`, MAX_AGENDA_DETAIL_LENGTH),
    howToResolve:
      'Open the ferret’s terminal, read the screen and choose. The Warden never chooses one for you. This notice closes itself when the screen is gone.',
    context: `Harness dialog (${kind}) seen on ${name}.`,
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
/** The third memory field of an episode whose notice was NOT raised because Conversation's ask for the dialog stood. */
const ASKED = 'asked';
/** How many looks in a row may fail to read the ask of a deferred dialog before the Warden raises its own notice (one never does). */
export const UNREADABLE_LOOKS = 2;
/** Whether an episode's entry stands for a raised notice (a held prompt and a deferred one have none). */
const hasCard = (entry: readonly string[]): boolean => entry[2] !== NO_CARD && entry[2] !== ASKED;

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
  /**
   * What the look read of Conversation's ask for each ferret's standing dialog: `true` it is open (no notice is raised, one standing is
   * closed), `false` it is definitely not. A ferret that is absent was not read, or the read failed: that changes nothing.
   */
  readonly asks?: ReadonlyMap<string, boolean>;
}): DialogPlan {
  const asks = input.asks ?? new Map<string, boolean>();
  const standing = new Map(dialogsToTell(input.dialogs).map(each => [each.sessionId, each]));
  const raise: WatchedDialog[] = [];
  const held: WatchedDialog[] = [];
  const persistent: { watched: WatchedDialog; episode: string }[] = [];
  const clear: { sessionId: string; dialogId: string }[] = [];
  const resolve: { sessionId: string; dialogId: string }[] = [];
  const next: Record<string, readonly string[]> = {};
  for (const [sessionId, entry] of Object.entries(input.memory)) {
    const told = entry[0];
    if (told === undefined) continue;
    const now = standing.get(sessionId);
    if (now?.dialog.id === told) {
      if (entry[2] !== NO_CARD) {
        const read = asks.get(sessionId);
        const deferred = entry[2] === ASKED;
        if (read === true) {
          // Conversation raises for this wait: no notice of ours, and the ref is closed whatever it was (a retry, a heal).
          resolve.push({ sessionId, dialogId: told });
          next[sessionId] = [told, '0', ASKED];
        } else if (read === false && deferred)
          raise.push(now); // the ask is gone and nothing of ours stands: the wait is ours again
        else if (deferred) {
          // An unreadable ask: one look changes nothing; the second in a row means nobody is known to be asking, so the wait is ours.
          const unreadable = Number(entry[3] ?? '0') + 1;
          if (unreadable >= UNREADABLE_LOOKS) raise.push(now);
          else next[sessionId] = [told, '0', ASKED, String(unreadable)];
        } else next[sessionId] = [told, '0']; // a notice that stands stays while its ask cannot be read
      } else if (now.requestId !== undefined && entry[6] !== undefined && now.requestId !== entry[6]) {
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
          : entry[2] === ASKED
            ? [told, String(misses), ASKED]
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
    } else if (asks.get(sessionId) === true) {
      resolve.push({ sessionId, dialogId: watched.dialog.id });
      next[sessionId] = [watched.dialog.id, '0', ASKED];
    } else raise.push(watched);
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
  /** Every ferret that is parked on a dialog right now. Throws when it cannot be read. */
  dialogs(): Promise<DialogInventory>;
  readonly memory: MachineMembersStore;
  readonly notices: DialogNoticePort;
  /** Leaves the screens a rule knows how to leave, before the owner is told of anything (`dialog-clear.ts`). Absent: none is. */
  readonly clear?: { clear(dialogs: readonly WatchedDialog[]): Promise<{ readonly toTell: readonly WatchedDialog[] }> };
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
   * Whether Conversation's ask for THIS dialog is open (the plan's `asks`): `false` is a definite no. THROWS when Asks cannot
   * be read. Absent: no ask is known, and every dialog gets its notice.
   */
  readonly asked?: (watched: WatchedDialog) => Promise<boolean>;
  /** Mints the token of a new held episode (the clock's instant). Absent: the dialog id stands in. */
  readonly episode?: () => string;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

/** The look: read the dialogs, plan, write the notices, remember. One at a time. */
export class WardenDialogWatch {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: DialogWatchPorts) {}

  /** Whether Conversation's ask for each card-worthy dialog is open: a ferret whose ask could not be read is left out (unknown). */
  private async readAsks(enabled: boolean, dialogs: readonly WatchedDialog[]): Promise<ReadonlyMap<string, boolean>> {
    const asks = new Map<string, boolean>();
    const read = this.ports.asked;
    if (!enabled || read === undefined) return asks;
    for (const watched of dialogsToTell(dialogs).filter(each => !isPromptWithoutCard(each))) {
      try {
        asks.set(watched.sessionId, await read(watched));
      } catch (error) {
        this.ports.record('fleet.warden_dialog_ask_unreadable', {
          sessionId: watched.sessionId,
          reason: String(error).slice(0, 200),
        });
      }
    }
    return asks;
  }

  /** `enabled` false (the Warden is off): nothing is raised, and what stands is closed. */
  look(enabled: boolean): Promise<DialogPlan | undefined> {
    return this.queue.run(async () => {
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
          dialogs = (await this.ports.clear.clear(dialogs)).toTell;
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
      const asks = await this.readAsks(enabled, dialogs);
      const plan = planDialogNotices({
        dialogs,
        memory,
        asks,
        ...(this.ports.episode === undefined ? {} : { mint: this.ports.episode }),
      });
      const next: Record<string, readonly string[]> = { ...plan.next };
      // A notice that could not be closed keeps its episode in memory and blocks a new one for that ferret: the next look closes it again.
      const stuck = new Set<string>();
      const close = async (sessionId: string, dialogId: string, say: boolean): Promise<void> => {
        try {
          await this.ports.notices.clear(sessionId, dialogNoticeRef(dialogId));
          if (say) this.ports.record('fleet.warden_dialog_cleared', { sessionId, dialogId });
        } catch (error) {
          stuck.add(sessionId);
          this.ports.record('fleet.warden_dialog_clear_failed', { sessionId, reason: String(error).slice(0, 200) });
        }
      };
      for (const { sessionId, dialogId } of plan.clear) await close(sessionId, dialogId, true);
      for (const { sessionId, dialogId } of plan.resolve) {
        const was = memory[sessionId];
        await close(sessionId, dialogId, was !== undefined && was[0] === dialogId && hasCard(was));
      }
      for (const sessionId of stuck) {
        const was = memory[sessionId];
        if (was === undefined) delete next[sessionId];
        else next[sessionId] = was;
      }
      for (const watched of plan.held)
        this.ports.record('fleet.warden_prompt_unanswered', {
          sessionId: watched.sessionId,
          dialogId: watched.dialog.id,
        });
      for (const { watched, episode } of plan.persistent) {
        const told = await this.ports.lead?.(watched, episode).catch(() => false);
        const kept = next[watched.sessionId];
        if (told === true && kept !== undefined) {
          next[watched.sessionId] = kept.map((field, at) => (at === 5 ? LEAD_TOLD : field));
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
        const written = await this.ports.notices.raise(dialogNotice(watched));
        if (written === 'rejected') {
          this.ports.record('fleet.warden_dialog_notice_failed', { sessionId: watched.sessionId });
          continue;
        }
        next[watched.sessionId] = [watched.dialog.id, '0'];
        if (written === 'created')
          this.ports.record('fleet.warden_dialog_raised', {
            sessionId: watched.sessionId,
            dialogId: watched.dialog.id,
            kind: watched.dialog.kind,
          });
      }
      if (JSON.stringify(next) !== JSON.stringify(memory)) await this.ports.memory.write(next);
      return plan;
    });
  }
}
