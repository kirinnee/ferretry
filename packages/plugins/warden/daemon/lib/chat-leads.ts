/**
 * WHAT THE WARDEN TELLS A LEAD THE OWNER CHATS WITH (`lead.ts`): one ordinary message, and never one turn for each cause. A lead that
 * works alone hears of a ferret that hangs in the same way, for a passive notice would not wake it.
 *
 * A lead that works alone gets a passive notice, which starts no turn. Mailbox refuses that road for an interactive ferret, so its words
 * wait HERE, on disk: what comes within {@link CHAT_LEAD_WINDOW_MS} goes together, a line for each. While the message cannot be typed
 * (words in its box, an open question, a held screen) it is tried again at every look, under the same id, so nothing is typed twice.
 *
 * TO THE PARENT, THEN TO THE PARENT: words this lead did not take within {@link CHAT_LEAD_UNREAD_MS} of the first try go to the next lead
 * above it, and so do those of a lead that ended. The owner hears only when no lead is left, in one quiet notice.
 *
 * WHILE THE OWNER IS AT THE LEAD (their hold, their words in its box, a question open to them) the next lead above still hears it after
 * those ten minutes. Where none is above, the owner does not: the lead gets it when they let go, or they hear it after
 * {@link CHAT_LEAD_HIS_MS}, so half a sentence left in a box hides nothing for long.
 *
 * A LEAD IN THE MIDDLE OF A TURN gets it when that ends, so its ten minutes begin then, {@link CHAT_LEAD_HIS_MS} after the first try at most.
 * That holds too for a message Mailbox typed and has no proof of (`kept`): the proof may come only with the end of the turn. There the
 * ten minutes begin at the end of the FIRST turn since the try, for a message that is lost would else wait as long as the lead works.
 *
 * A FERRET THAT HANGS (`hang`) is not over because its lead has the word: while it still hangs {@link CHAT_LEAD_UNREAD_MS} later and
 * the lead did not send it anything, the next lead above hears it, and so on. That time begins anew ONCE, at the end of the first turn
 * that ended since the lead has the word, for that turn may be about it; begun anew at every end it would never be over for a lead of many
 * short turns. It never ends in the middle of a turn, but {@link CHAT_LEAD_HIS_MS} are the most. It keeps the notice of its own for the
 * end, one for each such ferret, and its word is dropped once it shows life again or is stopped. One the Warden stopped is told in the
 * same way, and is over once a lead has the word: it may leave it stopped. What the Warden does to it after the word went is no second
 * word (`hangs-told.ts`): it replaces the words of the first for whoever has not got them yet ({@link ChatLeads.latest}).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { keptNothing } from './kept-nothing.ts';
import { LEAD_HAS_MOST_MS, LEAD_HAS_MS, leadsAbove, leadTime, lineIsCut, turnEndedSince } from './lead.ts';
import type { LeadOwnerNotice } from './lead-teller.ts';
import { isoFromMs } from './time.ts';
import { isTerminalStatus, type WardenSessionView } from './types.ts';

/** How long the first word waits for others to go with it: the same minute a ferret's message waits. */
export const CHAT_LEAD_WINDOW_MS = 60_000;
/** How long a lead has before the next one above it is told. */
export const CHAT_LEAD_UNREAD_MS = LEAD_HAS_MS;
/** With no lead above: how long the owner's own hold or words at the lead keep its words from being their notice. */
export const CHAT_LEAD_HIS_MS = LEAD_HAS_MOST_MS;
/** How long the lead is left alone once the owner was found there. */
const HIS_PAUSE_MS = 60_000;
/** Words older than this are dropped: the Warden was off, or nothing could be reached for a day. */
const CHAT_LEAD_KEPT_MS = 24 * 60 * 60_000;
/** The most words one message carries; the rest goes with the next. */
const WORDS_PER_MESSAGE = 20;
/** How many ids of words that went are remembered, so a caller that asks again after a crash is not told twice. */
const IDS_REMEMBERED = 40;

const WordSchema = z.object({
  id: z.string(),
  message: z.string(),
  since: z.number(),
  leadOnly: z.literal(true).optional(),
  stays: z.literal(true).optional(),
  hang: z
    .object({
      sessionId: z.string(),
      sourceRef: z.string(),
      subject: z.string(),
      why: z.string(),
      ping: z.literal(true).optional(),
    })
    .optional(),
  /** What the next lead reads in place of `message`: the Warden did more since this lead was written to. */
  next: z.string().optional(),
});
const PostSchema = z.object({
  words: z.array(WordSchema),
  /** The message on its way: written down before it is sent, and sent again as exactly this. `his`: when the owner was last found there. */
  sending: z
    .object({
      id: z.string(),
      words: z.array(z.string()),
      tried: z.number(),
      /** Mailbox may know the id: a refusal because of the owner's words keeps nothing, so only then its words may still change. */
      asked: z.boolean(),
      his: z.number().optional(),
      /** When the lead was last found in the middle of a turn. */
      busy: z.number().optional(),
      /** When its first turn since the try ended, for a message without proof. */
      turned: z.number().optional(),
    })
    .optional(),
  went: z.array(z.string()),
  /**
   * The words about a ferret that hangs which this lead has: since when, and the end of its first turn since then. The last thing it sent
   * the ferret begins both anew, but not `heard`: when it first had the word.
   */
  told: z
    .array(
      WordSchema.extend({
        at: z.number(),
        heard: z.number().optional(),
        turned: z.number().optional(),
      }),
    )
    .default([]),
});
type Post = z.infer<typeof PostSchema>;
type Word = z.infer<typeof WordSchema>;
type Told = Post['told'][number];
type Sending = NonNullable<Post['sending']>;

/**
 * What became of one try: `took` the lead has it; `his` refused, nothing typed or kept, because of the owner (their words in the box,
 * an open question); `his-kept` Mailbox keeps it for the same reason; `busy` Mailbox keeps it until the lead's turn ends; `kept` Mailbox
 * has it, for another reason or without proof that it landed; `no` it was refused or taken back.
 */
export type ChatLeadAnswer = 'took' | 'his' | 'his-kept' | 'busy' | 'kept' | 'no';

/** Why a message waits in Mailbox's own queue because of the owner: a question or a dialog open to them, their words, their typing. */
const HIS_WAITS: ReadonlySet<string> = new Set(['question', 'dialog', 'draft', 'typing']);
/** The lead is in the middle of a turn, so it gets the message when that ends: it waits in Mailbox, or in the harness's own queue (no reason). */
const WORK_WAITS: ReadonlySet<string> = new Set(['busy', 'compacting', '']);
const ON_ITS_WAY: ReadonlySet<string> = new Set(['accepted', 'queued']);

/**
 * What Mailbox's answer means for the word. Only one that was taken back (`cancelled`) can never reach the lead any more; of every other
 * that is not delivered (`unaccounted`, `timed_out`) Mailbox may still find the proof.
 */
export function wordFate(fate: string | undefined, waits: string | undefined): ChatLeadAnswer {
  const why = waits ?? '';
  if (fate === 'delivered') return 'took';
  if (fate === 'cancelled') return 'no';
  if (HIS_WAITS.has(why)) return 'his-kept';
  return WORK_WAITS.has(why) && ON_ITS_WAY.has(fate ?? '') ? 'busy' : 'kept';
}

type Sent =
  | {
      readonly ok: true;
      readonly value: { readonly fate?: string | undefined; readonly waitReason?: string | undefined };
    }
  | { readonly ok: false; readonly error: { readonly code: string } };

/**
 * The same of a whole answer. Only a refusal that proves that nothing was kept (`kept-nothing.ts`) is a letter the lead does not have; after
 * any other it may be with it, so its running turn decides, and the id stays. `asksHim`: the lead has a question open to the owner.
 */
export function letterAnswer(sent: Sent, asksHim: boolean): ChatLeadAnswer {
  if (sent.ok) return wordFate(sent.value.fate, sent.value.waitReason);
  const { code } = sent.error;
  if (!keptNothing(code)) return asksHim ? 'his-kept' : 'kept';
  return asksHim || code === 'composer_occupied' ? 'his' : 'no';
}

/** One word for a lead. `id` is the caller's own id of it; without one it is a new word each time. */
export interface LeadWord {
  readonly lead: string;
  readonly message: string;
  readonly id?: string | undefined;
  /** For leads and for nobody else: with no lead left it is dropped, never the owner's notice. */
  readonly leadOnly?: true | undefined;
  /** For this lead alone: whoever gives it goes to the next lead itself (`stuck-work.ts`, `orphans.ts`), so one it does not take is dropped. */
  readonly stays?: true | undefined;
  /** It says that a ferret hangs: the owner's notice of that, already masked. */
  readonly hang?: LeadOwnerNotice | undefined;
}

export interface ChatLeadPorts {
  offline(): Promise<boolean>;
  wardenOn(): Promise<boolean>;
  fleet(): Promise<readonly WardenSessionView[]>;
  /** Whether every ferret's record was read: just after a start one that is missing is not gone. */
  rosterWhole(): Promise<boolean>;
  /** Whether a person holds the lead's screen; `undefined` when that is not known: nothing is typed then either. */
  held(lead: string): boolean | undefined;
  /** One ordinary message under `id`. Asking again types nothing twice. */
  send(lead: string, message: string, id: string): Promise<ChatLeadAnswer>;
  /** The passive notice of a lead that works alone. Throws when it was refused. */
  passive(lead: string, message: string, id: string): Promise<void>;
  /** No lead is left: one quiet notice for the owner about what `lead` did not take. `true` once it stands. */
  owner(lead: string, words: readonly string[], id: string): Promise<boolean>;
  /** No lead is left: the owner's one notice of a ferret that hangs. `true` once it stands. */
  ownerHang(notice: LeadOwnerNotice): Promise<boolean>;
  /** Whether what the notice told of the ferret still holds. Throws when that cannot be read: then it does. */
  stillHangs(ferret: string, sourceRef: string): Promise<boolean>;
  /** When the lead last sent the ferret something after that instant: an act on it. `undefined`: nothing since. */
  leadSent(lead: string, ferret: string, afterMs: number): Promise<number | undefined>;
  mask(text: string): Promise<string>;
  readonly memory: {
    read(): Promise<Readonly<Record<string, readonly string[]>>>;
    write(posts: Readonly<Record<string, readonly string[]>>): Promise<void>;
  };
  log(what: string, detail: Readonly<Record<string, string | number>>): void;
  token(): string;
  nowMs(): number;
}

const EMPTY: Post = { words: [], went: [], told: [] };

const idOf = (...parts: readonly string[]): string =>
  `warden-chat-lead-${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;

/** One word is the message as it is; several are numbered, a line for each. */
export const chatLeadMessage = (messages: readonly string[]): string =>
  messages.length === 1
    ? (messages[0] as string)
    : [
        `The Warden has ${String(messages.length)} things for you:`,
        ...messages.map((message, at) => `${String(at + 1)}. ${message}`),
      ].join('\n');

const readPost = (stored: readonly string[] | undefined): Post => {
  try {
    const read = PostSchema.safeParse(JSON.parse(stored?.[0] ?? 'null'));
    return read.success ? read.data : EMPTY;
  } catch {
    return EMPTY;
  }
};

/** The post without the words that went (or were handed on), which are remembered by id. */
const without = (post: Post, gone: ReadonlySet<string>): Post => ({
  told: post.told,
  words: post.words.filter(word => !gone.has(word.id)),
  went: [...post.went, ...gone].slice(-IDS_REMEMBERED),
});

export class ChatLeads {
  /** One change of the memory at a time; a send never holds it. */
  private chain: Promise<unknown> = Promise.resolve();
  private looking = false;

  constructor(private readonly ports: ChatLeadPorts) {}

  /** `true`: the word is kept on disk and told from here. `false`: a lead that works alone, and no word of a ferret that hangs: the caller tells it. */
  async take(word: LeadWord): Promise<boolean> {
    const lead = (await this.ports.fleet()).find(session => session.config.id === word.lead);
    if (lead === undefined || (lead.config.mode === 'auto' && word.hang === undefined)) return false;
    await this.put(word.lead, [
      {
        id: word.id ?? this.ports.token(),
        message: await this.ports.mask(word.message),
        ...(word.leadOnly === true ? { leadOnly: true as const } : {}),
        ...(word.stays === true ? { stays: true as const } : {}),
        ...(word.hang === undefined ? {} : { hang: word.hang }),
      },
    ]);
    return true;
  }

  /** The ferrets that hang and whose lead has the word: which lead, and since when. What it sent the ferret since is no new word to it. */
  async hangs(): Promise<readonly { readonly ferret: string; readonly to: string; readonly at: string }[]> {
    return Object.entries(await this.ports.memory.read()).flatMap(([to, stored]) =>
      readPost(stored).told.flatMap(({ at, heard = at, hang }) =>
        hang === undefined ? [] : [{ ferret: hang.sessionId, to, at: isoFromMs(heard) }],
      ),
    );
  }

  /**
   * The Warden did more to a ferret whose hang was already told. Whoever was not written to yet reads this in place of the first words; a
   * lead that was is not written to again, and the next one above it reads this.
   */
  async latest(hang: LeadOwnerNotice, message: string): Promise<void> {
    const ofIt = (word: Word): boolean => word.hang?.sessionId === hang.sessionId;
    const posts = await this.ports.memory.read();
    for (const lead of Object.keys(posts)) {
      const { words, told } = readPost(posts[lead]);
      if (![...words, ...told].some(ofIt)) continue;
      await this.change(lead, post => {
        // What Mailbox may know keeps its words: the same id is never sent with other text.
        const fixed = new Set(post.sending?.asked === true ? post.sending.words : []);
        return {
          ...post,
          words: post.words.map(word =>
            ofIt(word) ? { ...word, hang, ...(fixed.has(word.id) ? { next: message } : { message }) } : word,
          ),
          told: post.told.map(word => (ofIt(word) ? { ...word, hang, next: message } : word)),
        };
      });
    }
  }

  /** One look at every lead that has words waiting. */
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      const posts = await this.ports.memory.read();
      const waiting = Object.keys(posts).filter(lead => {
        const { words, told } = readPost(posts[lead]);
        return words.length + told.length > 0;
      });
      if (waiting.length === 0 || (await this.ports.offline()) || !(await this.ports.wardenOn())) return;
      const fleet = new Map((await this.ports.fleet()).map(session => [session.config.id, session]));
      for (const lead of waiting) await this.lookAt(lead, readPost(posts[lead]), fleet);
    } finally {
      this.looking = false;
    }
  }

  private async change(lead: string, edit: (post: Post) => Post): Promise<Post> {
    const changed = this.chain.then(async () => {
      const posts = await this.ports.memory.read();
      const next = edit(readPost(posts[lead]));
      const { [lead]: _old, ...others } = posts;
      const empty = next.words.length + next.went.length + next.told.length === 0;
      await this.ports.memory.write(empty ? others : { ...others, [lead]: [JSON.stringify(next)] });
      return next;
    });
    this.chain = changed.catch(() => undefined);
    return await changed;
  }

  private async put(lead: string, words: readonly Omit<Word, 'since'>[]): Promise<void> {
    const since = this.ports.nowMs();
    await this.change(lead, post => {
      const known = new Set([...post.went, ...post.words.map(word => word.id)]);
      const fresh = words.filter(word => !known.has(word.id)).map(word => ({ ...word, since }));
      return { ...post, words: [...post.words, ...fresh] };
    });
  }

  /** The words about a ferret that hung and works again. */
  private async over(words: readonly Word[]): Promise<ReadonlySet<string>> {
    const found = new Set<string>();
    for (const word of words)
      if (
        word.hang !== undefined &&
        !(await this.ports.stillHangs(word.hang.sessionId, word.hang.sourceRef).catch(() => true))
      )
        found.add(word.id);
    return found;
  }

  private async lookAt(lead: string, before: Post, fleet: ReadonlyMap<string, WardenSessionView>): Promise<void> {
    const now = this.ports.nowMs();
    const over = await this.over([...before.words, ...before.told]);
    for (const told of before.told) await this.follow(lead, told, over.has(told.id), fleet);
    const post = await this.change(lead, kept => {
      // What Mailbox may know keeps its words as they are: the same id is never sent with other text.
      const fixed = new Set(kept.sending?.asked === true ? kept.sending.words : []);
      const words = kept.words.filter(
        word => now - word.since < CHAT_LEAD_KEPT_MS && (!over.has(word.id) || fixed.has(word.id)),
      );
      if (words.length === 0) return { words, went: kept.went, told: kept.told };
      if (kept.sending !== undefined) {
        const left = kept.sending.words.filter(id => words.some(word => word.id === id));
        if (kept.sending.asked || left.length === kept.sending.words.length) return { ...kept, words };
        if (left.length > 0)
          return { ...kept, words, sending: { ...kept.sending, id: idOf(lead, ...left), words: left } };
      }
      if (now - Math.min(...words.map(word => word.since)) < CHAT_LEAD_WINDOW_MS)
        return { words, went: kept.went, told: kept.told };
      const members = words.slice(0, WORDS_PER_MESSAGE).map(word => word.id);
      const sending = { id: idOf(lead, ...members), words: members, tried: now, asked: false };
      return { ...kept, words, sending };
    });
    const { sending } = post;
    if (sending === undefined) return;
    if (sending.his !== undefined && now - sending.his < HIS_PAUSE_MS) return;
    const words = post.words.filter(word => sending.words.includes(word.id));
    const gone = new Set(sending.words);
    const session = fleet.get(lead);
    const ended = session !== undefined && isTerminalStatus(session.state.status);
    let his = sending.his;
    let busy = sending.busy;
    let { turned } = sending;
    /** It works, and the message may be with it: nobody else hears it in the middle of that turn. */
    let inTurn = false;
    if (words.length > 0 && session !== undefined && !ended) {
      const held = this.ports.held(lead);
      let answer: ChatLeadAnswer = held === true ? 'his' : 'no';
      if (held === false) {
        if (!sending.asked) await this.mark(lead, { asked: true });
        answer = await this.ports.send(lead, chatLeadMessage(words.map(word => word.message)), sending.id);
        if (answer === 'took') {
          const hung = words.filter(word => word.hang !== undefined).map(word => ({ ...word, at: now }));
          await this.change(lead, kept => {
            const next = without(kept, gone);
            return { ...next, told: [...next.told, ...hung] };
          });
          this.ports.log('warden.chat_lead_told', { lead, words: words.length });
          return;
        }
      }
      if (answer === 'kept') {
        inTurn = session.state.turnState === 'working';
        turned ??= turnEndedSince(session, sending.tried);
        if (turned !== sending.turned) await this.mark(lead, { turned });
        answer = inTurn && turned === undefined ? 'busy' : 'no';
      }
      if (answer === 'busy') {
        busy = now;
        await this.mark(lead, { busy });
      } else if (answer !== 'no') {
        his = now;
        await this.mark(lead, { his: now, ...(answer === 'his' ? { asked: sending.asked } : {}) });
      }
    }
    const waited = now - sending.tried;
    const untaken = now - Math.max(sending.tried, busy ?? 0, turned ?? 0);
    const its = inTurn || untaken < CHAT_LEAD_UNREAD_MS;
    if (words.length > 0 && !ended && its && waited < CHAT_LEAD_HIS_MS) return;
    // Once the owner let go the lead has its ten minutes again before they hear it.
    const free = ended || his === undefined || now - his >= CHAT_LEAD_UNREAD_MS;
    const ownerToo = waited >= CHAT_LEAD_HIS_MS || (free && (await this.lineKnown(lead, fleet)));
    const stand = words.filter(word => !over.has(word.id));
    if (stand.length > 0 && !(await this.handOn(lead, stand, sending.id, fleet, ownerToo))) return;
    await this.change(lead, kept => without(kept, gone));
  }

  /** A lead HAS the word about a ferret that hangs. No act of it on that ferret after its time: the next lead above hears it, else the owner. */
  private async follow(
    lead: string,
    { at, heard = at, turned, ...word }: Told,
    over: boolean,
    fleet: ReadonlyMap<string, WardenSessionView>,
  ): Promise<void> {
    const id = word.hang?.sessionId ?? '';
    const ferret = fleet.get(id);
    const ended =
      over || (ferret === undefined ? await this.ports.rosterWhole() : isTerminalStatus(ferret.state.status));
    const now = this.ports.nowMs();
    const had = now - heard;
    const { turned: first, has } = leadTime(fleet.get(lead), { at, heard, turned }, from => now - from);
    if (first !== turned)
      await this.change(lead, kept => ({
        ...kept,
        told: kept.told.map(each => (each.id === word.id ? { ...each, turned: first } : each)),
      }));
    if (!ended && has) return;
    const sent =
      ended || had >= CHAT_LEAD_HIS_MS ? undefined : await this.ports.leadSent(lead, id, at).catch(() => undefined);
    if (sent !== undefined) {
      // It did something about it. That may not help, and no step of the ladder is told again: it has its time once more from there, two hours in all.
      const again = { at: sent, heard, turned: undefined };
      await this.change(lead, kept => ({
        ...kept,
        told: kept.told.map(each => (each.id === word.id ? { ...each, ...again } : each)),
      }));
      return;
    }
    const ownerToo = had >= CHAT_LEAD_HIS_MS || (await this.lineKnown(lead, fleet));
    if (!ended && !(await this.handOn(lead, [word], idOf(word.id, 'follow'), fleet, ownerToo))) return;
    await this.change(lead, kept => ({ ...kept, told: kept.told.filter(each => each.id !== word.id) }));
  }

  /** Whether it is known who stands above: not while a record of that line was not read yet. */
  private async lineKnown(lead: string, fleet: ReadonlyMap<string, WardenSessionView>): Promise<boolean> {
    return !lineIsCut(lead, fleet) || (await this.ports.rosterWhole());
  }

  private async mark(lead: string, what: Partial<Sending>): Promise<void> {
    await this.change(lead, kept =>
      kept.sending === undefined ? kept : { ...kept, sending: { ...kept.sending, ...what } },
    );
  }

  /** To the next lead above, and to the one above that when it refuses; then the owner's notice, if it may be. `false`: nobody has it yet. */
  private async handOn(
    from: string,
    all: readonly Word[],
    id: string,
    fleet: ReadonlyMap<string, WardenSessionView>,
    ownerToo: boolean,
  ): Promise<boolean> {
    const words = all.filter(word => word.stays !== true);
    if (words.length === 0) return true;
    for (const lead of leadsAbove(from, fleet)) {
      // One that works alone hears the passive notice, but of a ferret that hangs.
      const passive = fleet.get(lead)?.config.mode === 'auto' ? words.filter(word => word.hang === undefined) : [];
      if (passive.length > 0) {
        const told = await this.ports
          .passive(lead, chatLeadMessage(passive.map(word => word.message)), idOf(id, lead))
          .then(
            () => true,
            () => false,
          );
        if (!told) continue;
      }
      const woken = words.filter(word => !passive.includes(word));
      if (woken.length > 0)
        await this.put(
          lead,
          woken.map(({ since: _since, next, message, ...word }) => ({
            ...word,
            message: next ?? message,
            id: idOf(word.id, lead),
          })),
        );
      this.ports.log('warden.chat_lead_handed_on', { from, lead, words: words.length });
      return true;
    }
    if (!ownerToo) return false;
    const owners = words.filter(word => word.leadOnly !== true && word.hang === undefined);
    const hung = words.flatMap(word => (word.leadOnly === true || word.hang === undefined ? [] : [word.hang]));
    // Each stands under its own key, so one that was written is found again when a later one is refused.
    for (const notice of hung) if (!(await this.ports.ownerHang(notice))) return false;
    if (
      owners.length > 0 &&
      !(await this.ports.owner(
        from,
        owners.map(word => word.message),
        id,
      ))
    )
      return false;
    const what = owners.length + hung.length > 0 ? 'warden.chat_lead_owner' : 'warden.chat_lead_unheard';
    this.ports.log(what, { from, words: words.length });
    return true;
  }
}
