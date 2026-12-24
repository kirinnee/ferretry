import { createHash } from 'node:crypto';
import { type AsksApiV2, AskIdSchema, clipLines, ferretInTitle } from '@ferretry/core-asks/contract/v2';
import type { PromptAskRef, PromptWaitRecord } from '../../../contract/wire-prompt.ts';
import {
  nameOfFerret,
  promptEntry,
  promptKey,
  promptHowToResolve,
  PROMPT_WHY,
  promptRefOfKey,
  promptSubject,
  readPrompt,
  type PromptRead,
  UNREAD_WAIT,
} from '../lib/prompt-wait.ts';

/** A helper whose question has stood past its hold, as its lead's task needs it. */
interface Due {
  readonly lead: string;
  readonly name: string | undefined;
  /** The helper's callsign, the reference to its chat; none for a ferret known only by its id. */
  readonly callsign: string | undefined;
  readonly ref: PromptAskRef;
  readonly words: string;
  readonly stand: string | undefined;
}

/** A lead's one task, as this process raised it. */
interface Group {
  readonly ref: string;
  readonly text: string;
  readonly members: number;
  readonly buzzedAt: number;
}

/** What every prompt card's raise key starts with (Asks' chat panel reads `conversation.prompt:p:<kind>:` to skip a card the chat already has). */
const PROMPT_KEY_PREFIX = 'conversation.prompt:';
/**
 * A prompt card's raise key: one card per wait occurrence, for life (a wait that comes back is a new occurrence), ending in the
 * prompt's own id, which is how the chat tells whether the card it shows is for THIS wait (Asks' `harnessPromptIdOfKey`).
 */
const promptKeyOf = (entry: string, ref: PromptAskRef): string => `${PROMPT_KEY_PREFIX}${entry}:${ref.prompt}`;
/** A request id is the act it is: one close of one card is one request. */
const closeRequest = (id: string): string => `p-close-${id}`;

/**
 * How often every ferret that could be parked (`idle`) is looked at again, whatever was or was not reported: a safety net
 * under the event, so a question whose announcement was lost (or never made) is found within a minute. A look is a read of
 * the stored state document, never of the pane.
 */
export const LOOK_AGAIN_MS = 60_000;

/**
 * How long a wait stands before it is told: a question the Warden answers in this time makes no task and no notice. Counted from
 * when the turn watch recorded the question (`turnStateAt`), so a restart does not start it again.
 */
export const HOLD_MS = 60_000;

/**
 * The hold of a HELPER whose lead is live and not itself waiting AND whose kind of question a lead can answer
 * ({@link PromptAsks}'s `leadCanAnswer`, false for every kind today): its lead can answer, so the owner is asked only after five
 * minutes. It is judged again at every look: a lead that ends (or cannot be read, or starts waiting itself) meanwhile makes it
 * {@link HOLD_MS} from then on, so a question that has stood for a minute is told at once. The cap for a screen that flips counts
 * from the END of this hold (5 + 3 minutes).
 */
export const HELPER_HOLD_MS = 300_000;

/** A helper joining a group of its lead's helpers makes the group buzz again only when this long has passed since its last buzz. */
export const GROUP_BUZZ_AGAIN_MS = 600_000;
/** What a group of helpers' raise key starts with: one task per lead. */
const GROUP_KEY_PREFIX = 'conversation.prompt:g:';

/**
 * How long a ferret may stand in ONE needs-input (the turn watch's stored instant unchanged) before it is told whichever question
 * the pane shows: a screen whose reading flips (unread, read, another id after a resize) restarts the minute with every flip and
 * would otherwise wait for ever with no line.
 */
export const STAND_CAP_MS = 180_000;

/** The most words a task carries as context (Asks' own bound is far larger; a prompt is never near it). */
const MAX_CONTEXT = 8_000;

/**
 * What the prompt obligations need of Asks: raise (idempotent by raise key) and close. `find` (by raise key) is asked
 * only to find a task whose id was never saved: never on a steady tick.
 */
export type PromptAsksPort = Pick<AsksApiV2, 'raise' | 'close' | 'find'>;

/** Conversation's own memory of each ferret's waits, one record per ferret, replaced whole (`PROMPT_WAIT_STATE`). */
export interface PromptRecords {
  /** The ferrets that have a record. */
  list(): Promise<readonly string[]>;
  /** Throws when the record exists and cannot be read: a damaged record is not "no record". */
  read(ferret: string): Promise<PromptWaitRecord | undefined>;
  write(ferret: string, record: PromptWaitRecord): Promise<void>;
  remove(ferret: string): Promise<void>;
}

/** One ferret as the sweep sees it: its lifecycle state (`idle` is the one a parked pane is in; `stopped` waits on nobody). */
export interface PromptRoster {
  readonly id: string;
  /** The ferret's name (its callsign), as Ferrets lists it: what the card says instead of the id. */
  readonly name?: string | undefined;
  /** Ferrets' own word that `name` is the ferret's id, not a name (`FerretSummary.unnamed`). */
  readonly unnamed?: true | undefined;
  readonly state: 'starting' | 'working' | 'idle' | 'stopped';
  /** The ferret's lead (the ferret that started it), when it is a helper. */
  readonly parent?: string | undefined;
}

/**
 * THE PROMPT OBLIGATIONS: a ferret parked on a permission prompt or a harness dialog waits on the owner exactly like
 * an ask does, so it IS an Agenda task (Asks' source `prompt`), raised once per wait and closed the moment the wait
 * ends (answered in the console, the pane moved on, the ferret stopped or went away). Nothing here answers the prompt.
 *
 * The question watch's tick drives it, but a tick reads nothing on its own: a pane is read only for a ferret that was
 * REPORTED CHANGED since the last sweep ({@link changed}: Ferrets said its state moved, or a turn moved inside `idle`), that
 * is owed a task (its record says it is waiting) or whose last look failed, plus a reconciliation of every ferret that
 * could be parked (`idle`) on the first sweep after boot and again once every {@link LOOK_AGAIN_MS}. Between those, twenty
 * idle ferrets nobody touched cost no read. A task is closed by the ref this sweep
 * was handed when it raised it, kept in {@link PromptRecords}; a raise that succeeded but whose ref was not saved (the
 * save failed, the daemon died) is found again by its durable `(source, entry)` before its record is cleared, replaced
 * or removed, so no task is stranded and none is doubled (a child's task lands on its lead's board: the board a task is
 * on says nothing about whose it is). A raise or a close that failed is asked again by the next sweep, and said once
 * until it works.
 *
 * Each wait is an OCCURRENCE: the same prompt asked again after the wait was positively seen to end is a new task,
 * because Asks keeps `(source, entry)` for life. Only a positive reading ends a wait: an empty or failed read is no
 * evidence, so a transient `{}` never closes a task. Nor does it settle a ferret that was reported changed: its read is
 * asked again (one per sweep) until a positive reading comes back, or the one event that said it moved is lost.
 */
export class PromptAsks {
  readonly #failing = new Set<string>();
  /** The ferrets reported changed since the last sweep took them. */
  #changed = new Set<string>();
  #reconciled = false;
  /** When every idle ferret was last looked at (ms on the injected clock). */
  #lookedAllAt = 0;
  /** When each ferret's standing wait began (ms), for the wait this process has looked at: `key` says which one. */
  readonly #since = new Map<string, { readonly key: string; readonly ms: number }>();
  /** The stored instant of the needs-input a ferret's raised task was raised for (this process): the same stand keeps its one task. */
  readonly #raisedFor = new Map<string, string>();
  #records: Map<string, PromptWaitRecord> | undefined;
  /** The roster of the sweep running now: a helper's hold depends on its lead. */
  #roster = new Map<string, PromptRoster>();
  /** The helpers whose question has stood past its hold: their task is settled with their siblings' (one task per lead when several wait). */
  readonly #due = new Map<string, Due>();
  /** The one task of a lead's several waiting helpers, as this process raised it. */
  readonly #groups = new Map<string, Group>();
  /** The leads whose last settling failed (said once, asked again by the next sweep). */
  readonly #groupFailing = new Set<string>();
  /** The leads whose group task was looked for once after boot (a restart forgets which was open). */
  readonly #groupsChecked = new Set<string>();

  constructor(
    private readonly asks: PromptAsksPort,
    private readonly read: (ferret: string) => Promise<PromptRead | undefined>,
    private readonly store: PromptRecords,
    private readonly warn: (message: string) => void,
    /** The time in ms, from the daemon's clock. */
    private readonly now: () => number = Date.now,
    /** Whether the ferret has a structured question open (it has its own card, which this one must not double). */
    private readonly hasQuestion: (ferret: string) => Promise<boolean> = async () => false,
    /**
     * THE ONE FACT: a lead can answer a question of this kind for its helper. False for every kind: no route, tool or message lets a
     * lead press Allow on a permission or answer a dialog (each is a person's), so every helper's question is held {@link HOLD_MS}
     * like any ferret's. The five-minute hold below is dormant behind it, kept for the day a lead can.
     */
    private readonly leadCanAnswer: (kind: PromptAskRef['kind']) => boolean = () => false,
  ) {}

  /** Ferrets said this ferret changed (its state, its stop, its removal): the next sweep reads its pane. */
  changed(ferret: string): void {
    this.#changed.add(ferret);
  }

  /** The ferrets whose record says a task is owed for them (waiting, or holding a raised ask): the sweep must see each. */
  async owed(): Promise<readonly string[]> {
    const records = await this.#loaded();
    return records === undefined
      ? []
      : [...records].filter(([, record]) => record.waiting || record.ask !== undefined).map(([id]) => id);
  }

  /** Makes the Agenda say what the panes that could be parked say. Never throws: a failure is said once and retried. */
  async sweep(roster: readonly PromptRoster[]): Promise<void> {
    const records = await this.#loaded();
    if (records === undefined) return;
    this.#roster = new Map(roster.map(ferret => [ferret.id, ferret]));
    const live = new Map(roster.map(ferret => [ferret.id, ferret.state]));
    const names = new Map(roster.map(ferret => [ferret.id, nameOfFerret(ferret)]));
    const owed = [...records].filter(([, record]) => record.waiting || record.ask !== undefined).map(([id]) => id);
    const reported = [...this.#changed];
    this.#changed = new Set();
    const first = !this.#reconciled;
    this.#reconciled = true;
    const at = this.now();
    // A clock set BACK leaves `at` before the last look: a look is due then too, or the net would sleep until the old time.
    const everyone = first || at < this.#lookedAllAt || at - this.#lookedAllAt >= LOOK_AGAIN_MS;
    if (everyone) this.#lookedAllAt = at;
    const candidates = new Set([
      ...(everyone ? roster.filter(ferret => ferret.state === 'idle').map(ferret => ferret.id) : []),
      ...reported.filter(id => live.get(id) === 'idle'),
      ...owed,
      ...[...this.#failing].filter(id => live.get(id) === 'idle'),
    ]);
    for (const id of this.#failing) if (!candidates.has(id)) this.#failing.delete(id);
    const reportedIds = new Set(reported);
    for (const id of candidates) {
      try {
        const state = live.get(id);
        let known = true;
        if (state === undefined || state === 'stopped') await this.#ended(id, state === undefined);
        else known = await this.#look(id, names.get(id));
        // An unknown reading (`{}`, no turn state) of a ferret that was reported changed or is already owed a retry is no
        // evidence: it stays eligible, one read per sweep, until a POSITIVE reading settles it. Unsaid: it is not a failure.
        if (known || !(reportedIds.has(id) || this.#failing.has(id))) this.#failing.delete(id);
        else this.#failing.add(id);
      } catch (error) {
        this.#fail(id, `conversation could not follow the prompt of ${id}: ${String(error)}`);
      }
    }
    await this.#settleGroups();
  }

  /** The records, read once after boot: what the last run left is what this one reconciles. */
  async #loaded(): Promise<Map<string, PromptWaitRecord> | undefined> {
    if (this.#records !== undefined) return this.#records;
    try {
      const loaded = new Map<string, PromptWaitRecord>();
      for (const id of await this.store.list()) {
        const record = await this.store.read(id);
        if (record !== undefined) loaded.set(id, record);
      }
      this.#failing.delete('');
      this.#records = loaded;
      return loaded;
    } catch (error) {
      this.#fail('', `conversation could not read what it recorded of the prompts: ${String(error)}`);
      return undefined;
    }
  }

  #fail(key: string, message: string): void {
    if (!this.#failing.has(key)) this.warn(message);
    this.#failing.add(key);
  }

  /** Reads the pane once: `false` when the reading was unknown (no evidence), `true` when it settled the ferret. */
  async #look(id: string, name: string | undefined): Promise<boolean> {
    const read = await this.read(id);
    let reading = readPrompt(read);
    // Parked on a screen nobody could read (no question of its own either) still waits on the owner: it says so, in words that claim nothing.
    if (reading.kind === 'ended' && read?.turnState === 'needs-input' && !(await this.hasQuestion(id)))
      reading = { kind: 'waiting', wait: UNREAD_WAIT };
    if (reading.kind === 'unknown') return false;
    if (reading.kind === 'ended') {
      await this.#ended(id, false);
      return true;
    }
    const { ref, words } = reading.wait;
    const key = promptKey(ref);
    let record = this.#records?.get(id);
    const since = this.#sinceOf(id, key, record, read?.turnStateAt, ref.kind);
    const stand = read?.turnStateAt;
    if (record?.ask !== undefined && record.key === key && stand !== undefined && !this.#raisedFor.has(id))
      this.#raisedFor.set(id, stand);
    // The same stand (the turn watch's instant unchanged) already has its one task: a pane whose reading flips is not another question.
    if (
      record?.waiting === true &&
      record.key !== key &&
      record.ask !== undefined &&
      stand !== undefined &&
      this.#raisedFor.get(id) === stand
    )
      return true;
    if (record?.waiting !== true || record.key !== key) {
      // A new wait: another prompt than the one held, or the same one again after the wait was seen to end.
      if (record !== undefined) await this.#withdraw(id, record);
      record = { format: 1, key, occurrence: (record?.occurrence ?? 0) + 1, waiting: true };
      await this.#save(id, record);
    }
    const lead = this.#roster.get(id)?.parent;
    if (record.ask !== undefined && lead === undefined) return true;
    // Held: the wait is recorded (so every tick looks again) but nothing is raised until it has stood for its hold.
    const hold = this.#holdOf(id, ref.kind);
    if (record.ask === undefined && this.now() - since < hold && !this.#stoodTooLong(stand, hold)) {
      this.#due.delete(id);
      return true;
    }
    if (lead !== undefined) {
      // A helper's task is settled with its siblings' at the end of the sweep: one task per lead when several wait.
      const named = this.#roster.get(id);
      this.#due.set(id, { lead, name, callsign: named?.unnamed === true ? undefined : named?.name, ref, words, stand });
      return true;
    }
    await this.#raiseOwn(id, { name, ref, words, stand }, record);
    return true;
  }

  /** The ferret's own task for its wait (a task of one). */
  async #raiseOwn(
    id: string,
    wait: {
      readonly name: string | undefined;
      readonly ref: PromptAskRef;
      readonly words: string;
      readonly stand: string | undefined;
    },
    record: PromptWaitRecord,
  ): Promise<void> {
    const { name, ref, words, stand } = wait;
    const entry = promptEntry(id, ref, record.occurrence);
    const raise = {
      kind: 'task' as const,
      title: promptSubject(name, ref),
      why: PROMPT_WHY,
      howToResolve: promptHowToResolve(ref),
      ...(words.trim() === '' ? {} : { context: clipLines(words, MAX_CONTEXT) }),
      urgency: 2,
      about: { kind: 'ferret' as const, ref: id },
      from: id,
      raisedBy: 'daemon' as const,
    };
    const raised = await this.asks.raise(raise, {
      requestId: `p-raise-${entry}-${createHash('sha256').update(JSON.stringify(raise)).digest('hex').slice(0, 16)}`,
      raiseKey: promptKeyOf(entry, ref),
    });
    await this.#save(id, { ...record, ask: { id: raised, entry } });
    if (stand !== undefined) this.#raisedFor.set(id, stand);
  }

  /** Settles the task of every lead that has helpers waiting, or had a group task. A failure is said once and asked again by the next sweep. */
  async #settleGroups(): Promise<void> {
    const leads = new Set([...[...this.#due.values()].map(due => due.lead), ...this.#groups.keys()]);
    for (const lead of leads) {
      try {
        await this.#settleLead(lead);
        this.#groupFailing.delete(lead);
      } catch (error) {
        if (!this.#groupFailing.has(lead))
          this.warn(`conversation could not settle the task of the helpers of ${lead}: ${String(error)}`);
        this.#groupFailing.add(lead);
      }
    }
  }

  /**
   * ONE lead's helpers whose question has stood past its hold. One helper alone keeps its own task. Two or more are ONE task for the
   * lead: it names the lead and the number, its context names every helper with its question (one line each, each a reference to
   * the helper's chat), and it buzzes once when it opens. A later helper changes its wording in place (silently) unless ten minutes
   * have passed since the last buzz; a helper whose question ended leaves the list at once; with the last gone it closes.
   */
  async #settleLead(lead: string): Promise<void> {
    const members = [...this.#due].filter(([, due]) => due.lead === lead).sort(([a], [b]) => (a < b ? -1 : 1));
    const group = this.#groups.get(lead);
    if (members.length < 2) {
      if (group !== undefined) {
        await this.#closeGroup(group.ref);
        this.#groups.delete(lead);
      } else if (!this.#groupsChecked.has(lead)) {
        // A restart forgets which group was open: its task is found by its key once.
        for (const task of (await this.asks.find({ key: `${GROUP_KEY_PREFIX}${lead}`, state: ['open'] })).rows)
          await this.#closeGroup(task.id);
      }
      this.#groupsChecked.add(lead);
      const only = members[0];
      if (only === undefined) return;
      const record = this.#records?.get(only[0]);
      if (record !== undefined && record.ask === undefined) await this.#raiseOwn(only[0], only[1], record);
      return;
    }
    this.#groupsChecked.add(lead);
    // Their own tasks give way to the group's; a task that is closed this way is never reopened (a new occurrence is its own).
    for (const [id] of members) {
      const record = this.#records?.get(id);
      if (record?.ask === undefined) continue;
      await this.#close(record.ask);
      const { ask: _ask, ...rest } = record;
      await this.#save(id, { ...rest, occurrence: record.occurrence + 1 });
      this.#raisedFor.delete(id);
    }
    const wording = this.#groupWording(lead, members);
    const text = JSON.stringify(wording);
    const now = this.now();
    if (group !== undefined && text === group.text) return;
    const more = group !== undefined && members.length > group.members;
    if (group !== undefined && more && now - group.buzzedAt >= GROUP_BUZZ_AGAIN_MS) {
      await this.#closeGroup(group.ref);
      this.#groups.delete(lead);
    }
    const reopened = this.#groups.get(lead) === undefined;
    const ref = await this.asks.raise(
      {
        kind: 'task',
        ...wording,
        urgency: 2,
        about: { kind: 'ferret', ref: lead },
        from: lead,
        raisedBy: 'daemon',
      },
      { requestId: `p-group-${lead}-${now}`, raiseKey: `${GROUP_KEY_PREFIX}${lead}`, mode: 'standing' },
    );
    this.#groups.set(lead, {
      ref,
      text,
      members: members.length,
      buzzedAt: reopened || group === undefined ? now : group.buzzedAt,
    });
  }

  /** What the lead's one task says: the lead and the number in the title, every helper with its question in the context. */
  #groupWording(
    lead: string,
    members: readonly (readonly [string, Due])[],
  ): { title: string; why: string; howToResolve: string; context: string } {
    const leadName = ferretInTitle(nameOfFerret(this.#roster.get(lead) ?? {}));
    const lines = members.map(([id, due]) => {
      const first = due.words.split('\n').find(line => line.trim() !== '') ?? '';
      return `- :${due.callsign ?? id}${first === '' ? '' : ` — ${first.trim().slice(0, 160)}`}`;
    });
    return {
      title: `${leadName} has ${members.length} helpers waiting for you`,
      why: 'They cannot go on until they get an answer.',
      howToResolve:
        'Open each helper’s chat and answer there. A helper leaves this list when its question is answered.',
      context: clipLines(lines.join('\n'), MAX_CONTEXT),
    };
  }

  async #closeGroup(ref: string): Promise<void> {
    const id = AskIdSchema.parse(ref);
    await this.asks.close(id, { reason: 'withdrawn' }, { requestId: closeRequest(id) });
  }

  /**
   * How long this ferret's question is held before the owner is told. A helper whose lead is live and not itself waiting is held
   * for {@link HELPER_HOLD_MS} (the lead can answer); a lead that is stopped, gone from the roster (it cannot be read) or itself
   * parked on the owner cannot, so the helper is held only {@link HOLD_MS}, like any other ferret.
   */
  #holdOf(id: string, kind: PromptAskRef['kind']): number {
    const parent = this.#roster.get(id)?.parent;
    if (parent === undefined) return HOLD_MS;
    const lead = this.#roster.get(parent);
    if (!this.leadCanAnswer(kind)) return HOLD_MS;
    if (lead === undefined || lead.state === 'stopped') return HOLD_MS;
    return this.#records?.get(parent)?.waiting === true ? HOLD_MS : HELPER_HOLD_MS;
  }

  /** The ferret has stood in the same needs-input for {@link STAND_CAP_MS} past its hold: told, whichever question the pane shows now. */
  #stoodTooLong(stand: string | undefined, hold: number): boolean {
    const began = stand === undefined ? Number.NaN : Date.parse(stand);
    return !Number.isNaN(began) && this.now() - began >= (hold === HELPER_HOLD_MS ? hold : 0) + STAND_CAP_MS;
  }

  /**
   * When this wait began. A question this process has looked at before keeps the time it was first held at; a wait the
   * record already held (a restart) or a first look takes the turn watch's stored instant, so the count is from when the
   * question came, never from this look. Another question straight after one that was never seen to end starts now (the
   * stored instant belongs to the turn, which did not change), unless the first had already been told: the owner is
   * already being asked, so the new question replaces it at once and keeps the time of the wait it replaces.
   */
  #sinceOf(
    id: string,
    key: string,
    record: PromptWaitRecord | undefined,
    stored: string | undefined,
    kind: PromptAskRef['kind'],
  ): number {
    const held = this.#since.get(id);
    const now = this.now();
    if (held?.key === key) {
      if (held.ms <= now) return held.ms;
      // The clock was set back past the instant the wait began: its minute starts again from now, never an hour from then.
      this.#since.set(id, { key, ms: now });
      return now;
    }
    const parsed = stored === undefined ? Number.NaN : Date.parse(stored);
    const another = record?.waiting === true && record.key !== key;
    const told = record?.ask !== undefined || (held !== undefined && now - held.ms >= this.#holdOf(id, kind));
    const carried = another && told ? held?.ms : undefined;
    const ms = carried ?? (another || Number.isNaN(parsed) ? now : Math.min(parsed, now));
    this.#since.set(id, { key, ms });
    return ms;
  }

  /** A positive reading that the wait is over (or the ferret is gone): its task is closed by the ref it was raised with. */
  async #ended(id: string, gone: boolean): Promise<void> {
    const record = this.#records?.get(id);
    if (record === undefined) return;
    await this.#withdraw(id, record);
    this.#since.delete(id);
    this.#raisedFor.delete(id);
    this.#due.delete(id);
    if (gone) {
      await this.store.remove(id);
      this.#records?.delete(id);
    } else if (record.waiting || record.ask !== undefined) {
      const { ask: _ask, ...rest } = record;
      await this.#save(id, { ...rest, waiting: false });
    }
  }

  /**
   * Closes the task of a record's occurrence before the record is cleared, replaced or removed. The saved ref names it;
   * with none saved but the wait recorded, a raise may have succeeded whose id was never written, so the task is found
   * by its durable raise key (the entry is deterministic), and every one open is closed.
   */
  async #withdraw(id: string, record: PromptWaitRecord): Promise<void> {
    if (record.ask !== undefined) return await this.#close(record.ask);
    if (!record.waiting) return;
    const ref = promptRefOfKey(record.key);
    if (ref === undefined) return;
    const key = promptKeyOf(promptEntry(id, ref, record.occurrence), ref);
    for (const task of (await this.asks.find({ key, state: ['open'] })).rows)
      await this.asks.close(task.id, { reason: 'withdrawn' }, { requestId: closeRequest(task.id) });
  }

  async #close(ask: NonNullable<PromptWaitRecord['ask']>): Promise<void> {
    const id = AskIdSchema.parse(ask.id);
    await this.asks.close(id, { reason: 'withdrawn' }, { requestId: closeRequest(id) });
  }

  async #save(id: string, record: PromptWaitRecord): Promise<void> {
    await this.store.write(id, record);
    this.#records?.set(id, record);
  }
}
