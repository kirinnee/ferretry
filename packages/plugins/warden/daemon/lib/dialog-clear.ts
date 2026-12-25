/**
 * DIALOG CLEAR: a ferret parked on a harness screen a rule knows how to leave, left at once.
 *
 * ═══ WHY ═══
 *
 * A screen a key can dismiss should not wait for a person (a dangerous `rm` sat on its prompt for 1.5 minutes before
 * anyone noticed). The dialog look (`dialog-watch.ts`) already reads every ferret's recorded dialog; this is what it
 * does with the ones a rule names, in the same look, before it would tell the owner about them.
 *
 * ═══ WHAT IT DOES ═══
 *
 * For each dialog a rule fits (`dialog-rules.ts`), ONCE per episode:
 *
 *   1. reads the ferret's live frame and confirms the screen is still up (the recorded dialog can lag the pane, and Esc
 *      on a pane that moved on would interrupt a turn), the rule's fixed phrase is on it, and the runner's own reader
 *      says the KIND the rule presses on blocks it (a `choose` rule: a dialog; Esc on a permission prompt: a permission
 *      prompt), because the recorded words can name a screen that has since been replaced by another kind;
 *   2. plans the keys. No plan (a row that grants, a cursor it cannot read, no such row) leaves the dialog to the notice;
 *   3. moves the cursor, reads again and checks it is on the row — and only then confirms. Esc needs no cursor;
 *      EVERY key is guarded in the write path itself: the port re-reads the pane immediately before it types and sends the
 *      key only if that frame still passes the same test as step 1 (a Claude composer swapped in after the look must not
 *      get an Esc, which interrupts its work). A frame that no longer passes is a key not sent, and the notice's;
 *   4. writes ONE journal line (ferret, harness, kind, rule id): no agenda card, no pane text.
 *
 * The same dialog on the same ferret is never keyed twice. If the next look still sees it ON SCREEN, the keys failed and
 * the dialog is handed back to the notice path ({@link DialogClearResult.toTell}); if the frame no longer shows it, the
 * keys worked and the record was only slow. A ferret's key refused (a Vault hold) is a failure the same way.
 *
 * A key is NEVER sent twice for one screen. Three rules keep that true when something fails (a missed key is acceptable, a second one is not):
 *
 *   - WRITE-AHEAD: the receipt is written BEFORE the first key; if it cannot be written, nothing is sent, and a daemon that exits after
 *     a key finds the receipt and presses nothing again. A press called off before any key takes its receipt back.
 *   - UNKNOWN is not empty: a read that FAILED (`UNREADABLE`) keeps every receipt and presses nothing; only a read that succeeded and
 *     shows the screen gone ends one.
 *   - An older receipt that holds only the dialog's bare id names the same screen: it counts as keyed, and is rewritten as the episode.
 *
 * The armed check is the guarded key's synchronous last look (`GuardedKey.last`), run by the runner after every read it makes and
 * immediately before it sends. GAP(warden): a host with no launch to bind (no `ferrets.handle`) types through the plain form key, whose
 * own pane read follows the check; only a guarded key can have nothing between the last look and the send.
 *
 * Never a grant: see `dialog-rules.ts`. Pure but for its ports.
 */
import type { FormKey } from '@ferretry/core-ferrets/contract';
import type { DialogRule } from '../../contract/dialog-rules.ts';
import { cursorRow, frameShows, planKeys, ruleFor } from './dialog-rules.ts';
import type { WatchedDialog } from './dialog-watch.ts';
import type { ClearableDialogWords } from './dialog-words.ts';
import { interactiveMayPress, isDriven, type ScreenState, stateAllows } from './interactive-gate.ts';
import type { MachineMembersStore } from './machine-notices.ts';
import { SerialQueue } from './serial-queue.ts';
import type { GuardedKey } from './guarded-key.ts';

/** The key the keyed episodes are kept under in the Warden's state file. */
export const DIALOG_CLEAR_REF = 'warden:dialog-clear';

/** The second member of a keyed episode that has already been reported failed, so it is journalled once. */
const FAILED = 'failed';

/**
 * The second member of a screen of an interactive ferret that was TOLD (the owner heard of it because its state could not be
 * read). While that episode lasts, a look that finds it held or typing keeps it told, so the notice is not closed and raised again.
 */
const TOLD = 'told';

/**
 * What a receipt is keyed by: the dialog's id AND a digest of its own words (title, body, rows). The id alone can be reused by a
 * later screen; two screens with one id and different words are two episodes. Only the digest is kept, never the words.
 */
function episodeOf(dialog: ClearableDialogWords): string {
  const words = JSON.stringify([dialog.title, dialog.body ?? '', dialog.options.map(option => option.label)]);
  let hash = 0x811c9dc5;
  for (let at = 0; at < words.length; at += 1) hash = Math.imul(hash ^ words.charCodeAt(at), 0x01000193) >>> 0;
  return `${dialog.id}#${hash.toString(16)}`;
}

/**
 * What `words` answers when the ferret's state could NOT be read. It is not "no dialog": only a read that succeeded and shows none may
 * end a receipt, so an unreadable one keeps every receipt of that ferret and presses nothing.
 */
export const UNREADABLE = 'unreadable' as const;

/** What one read of a ferret's dialog words found: the words, none (the read succeeded and shows no dialog), or {@link UNREADABLE}. */
export type WordsRead = ClearableDialogWords | typeof UNREADABLE | undefined;

/** The words of a read, or nothing when it found none or could not look (for a reader that keeps no receipt). */
export const knownWords = (read: WordsRead): ClearableDialogWords | undefined =>
  read === UNREADABLE ? undefined : read;

/** How long the pane gets to redraw after the cursor moved, before it is read again. */
const CURSOR_SETTLE_MS = 200;

/** One read of a ferret's live frame: only what the clear decides on. Never logged, never stored. */
export interface ClearFrame {
  /** The launch the adapter read before and after this frame. Older hosts cannot supply it. */
  readonly launch?: string;
  readonly visible: string;
  /** The runner's own reader says which kind blocks the frame (its closed code), or that nothing does. */
  readonly blocking: 'permission' | 'dialog' | false;
  /** What the runner's reader read of THIS frame (title, row count, footer) when it is a dialog: the only parse a notice rule trusts. */
  readonly dialog?: { readonly title: string; readonly options: number; readonly footer: string } | undefined;
}

/**
 * Whether the runner's reader agrees the live frame is the KIND of screen the rule presses on. The record lags the pane,
 * so a different kind of screen can be up by now; a `choose` rule presses on a dialog only, an Esc rule on a permission
 * prompt on a permission prompt only.
 */
const blocksAs = (rule: DialogRule, dialog: ClearableDialogWords, frame: ClearFrame): boolean =>
  frame.blocking === ('press' in rule.action && dialog.kind === 'permission' ? 'permission' : 'dialog');

export interface DialogClearPorts {
  /** Fresh connectivity check at the act boundary; unknown preserves the existing behavior. */
  offlineNow?(): Promise<boolean>;
  /** The shared connectivity verdict read synchronously, at its true age: no probe, no I/O inside the key's confirmation budget. Unknown is false. */
  offlineKnown?(): boolean;
  /** The rules in effect right now: the built-in ones the harness plugins provide and the ones the owner taught. */
  rules(): Promise<readonly DialogRule[]>;
  /**
   * Whether a rule `rules` returned is a BUILT-IN one (a harness plugin's), not one the owner wrote in `warden-dialogs.yaml`.
   * The owner's list for an interactive ferret is a list of built-in rules: absent, no rule counts, so none is pressed there.
   */
  builtIn?(rule: DialogRule): boolean;
  /** What the ferret is told after `ruleId` declined its prompt (the harness plugin's fixed words), or `undefined`: nothing. */
  nudgeOf?(ruleId: string): string | undefined;
  /**
   * The words of the ferret's dialog, read for this press only (pane text: never logged, stored or told). `undefined`: the read
   * succeeded and shows no dialog. {@link UNREADABLE}: it could not look, which keeps the ferret's receipts and presses nothing.
   */
  words(sessionId: string): Promise<WordsRead>;
  /** The ferret's live frame, or `undefined` when it cannot be read (gone, held, no pane). */
  frame(sessionId: string): Promise<ClearFrame | undefined>;
  /**
   * Presses one key; `false` when nothing was pressed. The port reads the live frame immediately before it types and
   * presses ONLY if `stillOn` accepts that frame, so the screen a rule was planned for is the one the key lands on.
   */
  key(sessionId: string, key: FormKey, stillOn: (frame: ClearFrame) => boolean, only?: GuardedKey): Promise<boolean>;
  /** Says a message to the ferret as its next turn, through the verified send. Never awaited, never fails the clear. `key` names ONE hint: the same key is never said twice. */
  nudge(sessionId: string, text: string, key?: string): void;
  sleep(ms: number): Promise<void>;
  /** The clock: a rule's hint is keyed by the moment of its press, so the same screen later is a new hint (absent: a hint of its own id each time). */
  nowMs?(): number;
  /**
   * Whether the owner of this clearer is still armed: asked right before EVERY key (as the guarded key's synchronous last look, after
   * every read the runner makes), so a clear already under way presses nothing once disarming starts. Absent: always armed.
   */
  armed?(): boolean;
  /**
   * What can be proved of an interactive ferret's screen right now (`interactive-gate.ts`). Absent: nothing can, so a
   * ferret the owner drives is never pressed. Never asked for an autonomous ferret.
   */
  screenState?(sessionId: string): Promise<ScreenState>;
  /** `[dialogId]` per ferret already keyed this episode. */
  readonly memory: MachineMembersStore;
  /**
   * The receipts ANOTHER clearer kept before this one existed (the shared one's, under its own ref), read and never written: a screen
   * it keyed is a screen this clearer must not key again, whether it holds the episode or the bare dialog id. When they cannot be read,
   * nothing new is pressed (unsure: a missed key is acceptable, a second one is not). Absent: there are none.
   */
  readonly inherited?: Pick<MachineMembersStore, 'read'>;
  /**
   * Warden Activity: ONE line per dismissal (a permission prompt declined with Esc is a `refuse_command`), called once after the confirming key went (never per retry, never when nothing
   * was sent). `detail` names the harness, the kind and the rule's id, never pane text.
   */
  acted(sessionId: string, action: 'dismiss_dialog' | 'refuse_command', outcome: 'done', detail: string): void;
  record(type: string, data: Readonly<Record<string, string>>): void;
}

/** What one look did. */
export interface DialogClearResult {
  /** The dialogs that are still the notice's: no rule, no plan, or the keys already failed. */
  readonly toTell: readonly WatchedDialog[];
  /** How many ferrets had keys pressed this look. */
  readonly cleared: number;
}

export class WardenDialogClear {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: DialogClearPorts) {}

  /**
   * Clear what a rule knows how to clear; answer what is left to tell.
   *
   * `standing` is every dialog that still stands, when `dialogs` is only some of them (a caller that clears one screen at a time):
   * the receipt of each standing screen that is not in `dialogs` is KEPT, never dropped, so a clear of one screen cannot make the
   * next look key another again. `unreadable` names the ferrets whose screen could NOT be read this look: a failed read proves
   * nothing, so their receipts are kept too. A receipt is forgotten ONLY when a successful read shows its screen gone: a ferret read
   * with no dialog (`dialogs` and `standing` empty of it) loses every receipt, so a new episode never inherits one. A receipt is also
   * keyed by the screen's own words (`episodeOf`), so a different screen under a reused dialog id is never taken for the keyed one.
   * Absent `standing`: `dialogs` is everything standing.
   */
  clear(
    dialogs: readonly WatchedDialog[],
    standing: readonly WatchedDialog[] = dialogs,
    unreadable: readonly string[] = [],
  ): Promise<DialogClearResult> {
    return this.queue.run(async () => {
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) return { toTell: dialogs, cleared: 0 };
      const rules = await this.ports.rules();
      const memory = await this.ports.memory.read();
      // What another clearer keyed before this one (one read per look); `undefined`: it could not be read, so nothing new is pressed.
      const earlier = await this.ports.inherited?.read().catch((): undefined => undefined);
      const earlierUnknown = this.ports.inherited !== undefined && earlier === undefined;
      // What is on disk NOW: the write-ahead of a receipt (before its keys) moves it, and the last write is compared with it.
      let onDisk: Record<string, readonly string[]> = memory;
      const next: Record<string, readonly string[]> = {};
      // What an outage that ends the look early leaves: each finished screen's receipt, and what stood before for every other one, so
      // the write-ahead of a press the outage called off is taken back and the key is still owed.
      const completed: Record<string, readonly string[]> = { ...memory };
      const settle = async (rows: Record<string, readonly string[]>): Promise<void> => {
        if (JSON.stringify(rows) !== JSON.stringify(onDisk)) await this.ports.memory.write(rows);
      };
      const toTell: WatchedDialog[] = [];
      // Ferrets whose words could not be read this look: whatever is remembered of them is kept, as for an unreadable screen.
      const unread = new Set<string>();
      let cleared = 0;
      for (const watched of dialogs) {
        if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
          await settle(completed);
          return { toTell: dialogs, cleared };
        }
        const { sessionId } = watched;
        // A ferret whose registered harness has no family row is never keyed: no rule, no key, the owner is told.
        // The screen's own words may only CONFIRM the registered family, never choose one.
        const registered = watched.harness;
        // The words are read only for a screen some rule is about, and must be the very dialog the look saw.
        const asked =
          registered !== undefined && rules.some(each => each.kind === watched.dialog.kind)
            ? await this.ports.words(sessionId)
            : undefined;
        if (asked === UNREADABLE) {
          // It could not look: the dialog is the notice's for now, nothing is pressed and no receipt is touched.
          unread.add(sessionId);
          toTell.push(watched);
          continue;
        }
        const read = asked;
        const dialog =
          registered !== undefined && read?.id === watched.dialog.id && read.harness === registered ? read : undefined;
        // The live frame says which rule is ABOUT this screen: a rule whose own phrase the frame does not show is no match, and the
        // next one is tried. A screen no rule is about is the command step's or the notice's, never dropped. A frame that cannot be
        // read is handed on, as for unreadable words.
        const live = dialog === undefined ? undefined : await this.ports.frame(sessionId);
        const rule =
          dialog === undefined || live === undefined
            ? undefined
            : ruleFor(dialog, rules, each => !(blocksAs(each, dialog, live) && !frameShows(each, dialog, live)));
        if (dialog === undefined || live === undefined || rule === undefined) {
          toTell.push(watched);
          continue;
        }
        // A ferret the owner drives: only the screens on the owner's list (`interactive-gate.ts`), and only while idle.
        const driven = isDriven(watched.mode);
        if (driven && !interactiveMayPress(rule.id, this.ports.builtIn?.(rule) === true)) {
          toTell.push(watched);
          continue;
        }
        const episode = episodeOf(dialog);
        const toldBefore = memory[sessionId]?.[0] === episode && memory[sessionId]?.[1] === TOLD;
        // A receipt is the screen's episode, or the BARE dialog id an older clearer wrote before the episode was keyed by its words:
        // that one names the same screen, and when unsure the screen is taken as keyed already (a missed key, never a second one).
        const receipt = memory[sessionId]?.[0];
        // ...or what another clearer left for it, by the same comparison (this one's own record of it is written below).
        const older = earlier?.[sessionId]?.[0];
        if ((receipt === episode && !toldBefore) || receipt === dialog.id || older === episode || older === dialog.id) {
          // Keyed already. Still on screen: the keys failed, and the owner is told once. Gone from it: they worked.
          const frame = live;
          const reported = memory[sessionId]?.[1] === FAILED;
          next[sessionId] = reported ? [episode, FAILED] : [episode];
          if (frame !== undefined && blocksAs(rule, dialog, frame) && frameShows(rule, dialog, frame)) {
            if (!reported) {
              next[sessionId] = [episode, FAILED];
              this.ports.record('fleet.warden_dialog_clear_failed', {
                sessionId,
                harness: rule.harness,
                kind: dialog.kind,
                rule: rule.id,
              });
            }
            toTell.push(watched);
          }
          completed[sessionId] = next[sessionId]!;
          continue;
        }
        if (earlierUnknown) {
          // Unsure whether the older clearer keyed this screen: nothing is pressed, and the owner is told.
          toTell.push(watched);
          continue;
        }
        if (driven) {
          const verdict = stateAllows(await this.screenStateOf(sessionId));
          // Held or typing: a person has the screen, so nothing is pressed and nothing is said, unless the owner was already
          // told of this very screen: then it stays told (no close and raise again). Unknown: told, never pressed.
          if (verdict === 'tell' || (verdict === 'wait' && toldBefore)) {
            toTell.push(watched);
            next[sessionId] = [episode, TOLD];
          }
          if (verdict !== 'press') continue;
        }
        // WRITE-AHEAD: the receipt is on disk BEFORE the first key, so a write that fails sends nothing and a daemon that dies after a key
        // finds it. A refused or called-off press takes it back below.
        const commit = async (): Promise<boolean> => {
          try {
            const ahead = { ...onDisk, [sessionId]: [episode] };
            await this.ports.memory.write(ahead);
            onDisk = ahead;
            return true;
          } catch {
            this.ports.record('fleet.warden_dialog_clear_receipt_unwritten', { sessionId });
            return false;
          }
        };
        const pressed = await this.press(sessionId, dialog, rule, driven, commit, live);
        if (pressed === 'stale') {
          // A person took the screen between the look and the key: the told stays told.
          if (toldBefore) {
            toTell.push(watched);
            next[sessionId] = [episode, TOLD];
          }
          continue;
        }
        if (pressed === 'failed') {
          next[sessionId] = [episode, FAILED];
          toTell.push(watched);
        } else {
          next[sessionId] = [episode];
          cleared += 1;
        }
        completed[sessionId] = next[sessionId]!;
      }
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
        await settle(completed);
        return { toTell: dialogs, cleared };
      }
      const handled = new Set(dialogs.map(each => each.sessionId));
      for (const sessionId of [...standing.map(each => each.sessionId), ...unreadable]) {
        const kept = onDisk[sessionId];
        if (!handled.has(sessionId) && kept !== undefined) next[sessionId] = kept;
      }
      for (const sessionId of unread) {
        const kept = memory[sessionId];
        if (kept !== undefined) next[sessionId] = kept;
      }
      await settle(next);
      return { toTell, cleared };
    });
  }

  /** A ferret whose state cannot be read is held: unknown. */
  private async screenStateOf(sessionId: string): Promise<ScreenState> {
    return (await this.ports.screenState?.(sessionId).catch(() => undefined)) ?? 'unknown';
  }

  /**
   * `stale`: the frame does not show the screen, or (a ferret the owner drives) a person has the screen now; nothing was
   * pressed, or no more was. `failed`: a plan or a key did not go.
   */
  private async press(
    sessionId: string,
    dialog: ClearableDialogWords,
    rule: DialogRule,
    driven: boolean,
    commit: () => Promise<boolean>,
    seen: ClearFrame,
  ): Promise<'sent' | 'failed' | 'stale'> {
    // The gate is asked again immediately before EVERY key of a ferret the owner drives, not once per press.
    let handedOver = false;
    let disarmed = false;
    const armed = (): boolean => {
      if (this.ports.armed?.() === false) disarmed = true;
      return !disarmed;
    };
    /**
     * THE ONE PLACE a key is typed. The armed check is its first statement and the key starts in the same turn. The key then needs the
     * pane bound (an await), so the SAME check goes with it as the guarded key's synchronous last look (`last`): the runner runs it after
     * every read it makes and immediately before it sends, with nothing awaited between, so a disarm that lands during any read (the
     * screen state, the cursor redraw, the pane binding, its metadata) presses nothing.
     */
    const act = (type: (last: () => boolean) => Promise<boolean>): Promise<boolean> =>
      armed() ? type(armed) : Promise.resolve(false);
    const send = async (key: FormKey, stillOn: (frame: ClearFrame) => boolean): Promise<boolean> => {
      if (driven && stateAllows(await this.screenStateOf(sessionId)) !== 'press') {
        handedOver = true;
        return false;
      }
      if ((await this.ports.offlineNow?.().catch(() => false)) === true) {
        handedOver = true;
        return false;
      }
      return await act(
        async last =>
          await this.ports.key(
            sessionId,
            key,
            // Also the last test on the frame the key is typed for, so a key with no guarded launch (an older host) is checked
            // immediately after its own final read.
            live => stillOn(live) && last(),
            launch === undefined
              ? undefined
              : {
                  launch,
                  last,
                  confirm: async () => {
                    // Inside the guard, the last look before the key is typed: the state and the shared outage verdict are read FIRST and
                    // the disarm asked LAST, so no read stands between the answer and the key.
                    const allowed =
                      stateAllows(await this.screenStateOf(sessionId)) === 'press' &&
                      this.ports.offlineKnown?.() !== true;
                    if (!allowed) handedOver = true;
                    return allowed && armed();
                  },
                },
          ),
      );
    };
    // A refusal because the owner of this clearer disarmed is no failed attempt: nothing is remembered and nobody is told.
    const failed = (): 'failed' | 'stale' => (handedOver || disarmed ? 'stale' : 'failed');
    // The frame the look read to choose the rule is the one the press starts from: no second read.
    const frame = seen;
    if (!blocksAs(rule, dialog, frame) || !frameShows(rule, dialog, frame)) return 'stale';
    if ((await this.ports.offlineNow?.().catch(() => false)) === true) return 'stale';
    const launch = frame.launch;
    const stillOn = (live: ClearFrame): boolean => blocksAs(rule, dialog, live) && frameShows(rule, dialog, live);
    const plan = planKeys(rule, dialog, frame.visible);
    if (typeof plan === 'string') {
      this.ports.record('fleet.warden_dialog_clear_skipped', {
        sessionId,
        kind: dialog.kind,
        rule: rule.id,
        why: plan,
      });
      return 'failed';
    }
    // The receipt is written BEFORE the first key. If it cannot be, nothing is sent (a missed key is acceptable, a second key is not).
    if (!(await commit())) return 'stale';
    for (const move of plan.moves) if (!(await send(move, stillOn))) return failed();
    if (plan.row !== undefined) {
      await this.ports.sleep(CURSOR_SETTLE_MS);
      const after = await this.ports.frame(sessionId);
      // Enter confirms whichever row the cursor is on: it must be positively on the one the rule chose.
      if (after === undefined || !blocksAs(rule, dialog, after) || cursorRow(after.visible, dialog) !== plan.row)
        return 'failed';
    }
    const onRow = (live: ClearFrame): boolean =>
      stillOn(live) && (plan.row === undefined || cursorRow(live.visible, dialog) === plan.row);
    if (!(await send(plan.confirm, onRow))) return failed();
    const nudge = this.ports.nudgeOf?.(rule.id);
    if (nudge !== undefined && !((await this.ports.offlineNow?.().catch(() => false)) === true))
      this.ports.nudge(
        sessionId,
        nudge,
        this.ports.nowMs === undefined ? undefined : `rule-${rule.id}-${dialog.id}-${this.ports.nowMs()}`,
      );
    // Esc on a permission prompt declines a command: it reads as such in Activity, not as a dismissed screen.
    if (dialog.kind === 'permission')
      this.ports.acted(sessionId, 'refuse_command', 'done', `Declined a command prompt (rule ${rule.id}).`);
    else
      this.ports.acted(
        sessionId,
        'dismiss_dialog',
        'done',
        `Dismissed a ${rule.harness} ${dialog.kind} screen (rule ${rule.id}).`,
      );
    this.ports.record('fleet.warden_dialog_autocleared', {
      sessionId,
      harness: rule.harness,
      kind: dialog.kind,
      rule: rule.id,
    });
    return 'sent';
  }
}
