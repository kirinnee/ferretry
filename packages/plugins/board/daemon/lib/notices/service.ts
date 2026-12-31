/**
 * THE NOTICES ABOUT PULL REQUESTS: whoever a pull request waits for is WOKEN and has to TAKE it (docs/board.md "A pull request waits for nobody"). Told is not
 * taken. The look at GitHub hands over what is true (`PullNotices`); everything after that is here.
 *
 * WHO HEARS IT is asked anew at each telling: the ferret that owns the task, and where that one has ended for good its own lead, and so on up; for a pull
 * request somebody follows, that ferret.
 *
 * WHO DOES NOT TAKE IT in time is told once more, then its lead is, then the lead above that one, and so up; at the very end the owner reads it on one item (`way-up.ts`). The Warden says which step
 * comes while it is there (`way`); while it is not, the same steps are taken here. One ferret gets one message for everything, and only so many in an hour: what
 * is held back stays open and goes with the next free place.
 *
 * WRITTEN FIRST, THEN SAID. The telling stands in the file with the name of its message before the message goes out, so a stop in between is repaired by the next
 * beat: the same name is the same message, and one that never arrived is sent again.
 */
import type {
  NoticeList,
  NoticeTakeRequest,
  NoticeTakeResponse,
  NoticeStep,
  NoticeTold,
  PullNotice,
  PullNoticeLeft,
  PullNoticesFile,
  PullNoticesWay,
  TaskId,
} from '../../../contract/index.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { BoardCaller } from '../board/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import type { HeldPull, PullLook, PullNotices } from '../pulls/types.ts';
import { heldOf, isOwners, isWaiting, reconciled, reopened, taken, takenAgainSince } from './model.ts';
import { type FerretNow, type NoticeFate, outOfTime, RESEND_MS, stepAfter, WAKES_AN_HOUR, wakesNow } from './way-up.ts';
import { type LastTold, noticeMessage, ownerLine, ownerTitle, pullInTitle, type ToldLine } from './words.ts';

const QUEUE = 'pull-notices';
/** How often it is looked who still waits. */
export const NOTICE_BEAT_MS = 20_000;
/** A new notice waits this long for others of the same ferret: one message for all. */
const GATHER_MS = 60_000;
/** The Warden asks every minute; one that did not ask for this long is not there. */
const WARDEN_AWAY_MS = 3 * 60_000;
/** How often the items of a lead are read again for the pull requests they name. */
const NAMED_AGAIN_MS = 60_000;
/** The name in the file for the last step: the owner reads an item and gets no message. */
const OWNER = 'owner';
/** Who has the news that nobody took. */
const NOBODY = 'nobody';

/** A pull request as an item may name it. */
export interface NamedPull {
  readonly url: string;
  readonly task?: TaskId;
}

/** Which pull requests the items of one lead name, as of `atMs`. */
interface NamedLook {
  readonly key: string;
  readonly atMs: number;
  readonly urls: ReadonlySet<string>;
}

/** One line before the owner. `at`: since when it stands there. */
export interface OwnerLine extends PullNoticeLeft, NamedPull {
  readonly at: string;
}

/**
 * One item before the owner. `merge`: pull requests that only wait for the owner's merge, on the item of the ferret that leads them; `nobody`: what no ferret took,
 * where no Warden keeps the list.
 */
export interface OwnerItem {
  readonly about: 'merge' | 'nobody';
  readonly lead?: string;
  readonly lines: readonly OwnerLine[];
}

/** What a notice needs of its task. */
export interface NoticeTask {
  readonly title: string;
  /** Who has to do with it: the ferret that owns it, then the one that holds it, for a task a person owns. */
  readonly ferrets: readonly string[];
}

export interface NoticesPorts {
  readonly serial: SerialRun;
  readonly read: () => Promise<PullNoticesFile>;
  readonly keep: (file: PullNoticesFile) => Promise<void>;
  /** The tasks by their id; one that is gone is not in it. */
  readonly tasksOf: (tasks: readonly TaskId[]) => Promise<ReadonlyMap<TaskId, NoticeTask>>;
  /** The ferret and those above it, nearest first. */
  readonly lineage: (ferret: string) => Promise<readonly string[]>;
  /** Whether it has ended for good. Throws while nobody can tell. */
  readonly isOver: (ferret: string) => Promise<boolean>;
  /** Who gets a message for this ferret: its lead where it is a helper, else itself. */
  readonly spokenFor: (ferret: string) => Promise<string>;
  /** Whether a message can be sent now at all. */
  readonly canSend: () => boolean;
  /** Sends one message as the Board, once per `sendId`; `stopped`: the ferret is stopped and is not started for it. */
  readonly send: (
    ferret: string,
    message: string,
    sendId: string,
    task: TaskId | undefined,
  ) => Promise<'stopped' | undefined>;
  readonly fateOf: (ferret: string, sendId: string) => Promise<NoticeFate>;
  readonly doing: (ferret: string) => Promise<FerretNow>;
  readonly nameOf: (ferret: string) => Promise<string>;
  /** How long a ferret at rest may leave a notice untaken. */
  readonly limitMs: () => number;
  /** Which of these pull requests an open item of this ferret names already; `undefined`: nobody can tell now. */
  readonly namedBy: (ferret: string, pulls: readonly NamedPull[]) => Promise<ReadonlySet<string> | undefined>;
  /**
   * Puts what is left for the owner on its tasks (`left-words.ts`), each line once. `false`: some of it did not go through, and is tried again.
   */
  readonly items: (items: readonly OwnerItem[], isEarly: boolean) => Promise<boolean>;
  readonly mintSendId: () => string;
  readonly now: () => string;
  readonly bin: string;
}

interface Telling extends Pick<NoticeTold, 'to' | 'sendId'> {
  readonly lines: readonly ToldLine[];
}

/** One notice on its way to its next step. */
interface Step {
  readonly notice: PullNotice;
  readonly next: Exclude<NoticeStep, 'first'>;
  /** The ferret that was told last. */
  readonly from: string;
  /** The nearest one above it that is there. */
  readonly lead: string | undefined;
}

const lastOf = (notice: PullNotice): NoticeTold | undefined => notice.told.at(-1);
const RANK: Readonly<Record<NoticeStep, number>> = { first: 0, again: 1, lead: 2, owner: 3 };

export class Notices implements PullNotices {
  /** When this daemon started: what is told before it has a ferret's own time. */
  private readonly startedMs: number;
  /** When the Warden last asked; a daemon that has just started gives it the time to come. */
  private askedMs: number;
  /** What the owner's items say now, by the beat that wrote them. */
  private itemsSay: string | undefined;
  /** What the items of each lead named at the last look; only the leads of now are in it. */
  private named: ReadonlyMap<string, NamedLook> = new Map();
  /** The messages on their way, by their id. A ferret that has to be started first takes minutes, and nobody else waits for that. */
  private readonly onTheWay = new Map<string, Promise<void>>();

  constructor(private readonly ports: NoticesPorts) {
    this.startedMs = Date.parse(ports.now());
    this.askedMs = this.startedMs;
  }

  /** The way up, as the Warden sees it. */
  readonly way: PullNoticesWay = {
    due: async () => {
      this.askedMs = this.nowMs();
      return (await this.overdue(await this.heard(await this.ports.read()))).map(({ notice, from, next }) => ({
        n: notice.n,
        ferret: from as FerretId,
        next,
      }));
    },
    go: async steps => {
      const asked = new Map(steps.map(each => [each.n, each.next]));
      const due = (await this.overdue(await this.ports.read())).filter(each => asked.has(each.notice.n));
      // It may send a notice further up than the Board would, never back down.
      const further = due.map(each => {
        const next = asked.get(each.notice.n) ?? each.next;
        if (RANK[next] <= RANK[each.next]) return each;
        return { ...each, next: next === 'lead' && each.lead === undefined ? ('owner' as const) : next };
      });
      await this.tell(new Map(), further);
    },
    left: async () => await this.left(),
  };

  async held(): Promise<readonly HeldPull[]> {
    return heldOf(await this.ports.read());
  }

  async reconcile(looks: readonly PullLook[]): Promise<void> {
    await this.change(file => reconciled(file, looks, this.ports.now()));
  }

  /** One beat: what nobody has taken is told to the ferret it waits for, and where no Warden looks, whose time is over goes one step further. */
  async beat(): Promise<void> {
    const file = await this.heard(await this.change(current => reopened(current, this.nowMs())));
    const waiting = file.open.filter(isWaiting);
    const isAlone = Math.abs(this.nowMs() - this.askedMs) >= WARDEN_AWAY_MS;
    if (waiting.length > 0 && this.ports.canSend()) {
      this.send(await this.unsent(waiting));
      const hearers = await this.hearersOf(waiting);
      const fresh = this.fresh(waiting, hearers);
      const isFresh = new Set([...fresh.values()].flat().map(each => each.n));
      const steps = isAlone ? (await this.overdue(file)).filter(each => !isFresh.has(each.notice.n)) : [];
      await this.tell(fresh, [...steps, ...this.withNobody(waiting, hearers)]);
    }
    // Right after a start nobody knows yet who keeps the list of what no ferret took, the Warden or the Board: what stands of it stays as it stands.
    const isEarly = !isAlone && this.askedMs === this.startedMs;
    await this.keepItems(isAlone ? await this.left() : [], isEarly);
  }

  /** The notices of this ferret, and of those below it; a person sees them all. */
  async list(caller: BoardCaller): Promise<NoticeList> {
    const { open } = await this.ports.read();
    return { at: this.ports.now(), notices: [...(await this.mine(open, caller))] };
  }

  async take(request: NoticeTakeRequest, caller: BoardCaller): Promise<NoticeTakeResponse> {
    const { open } = await this.ports.read();
    const asked = new Set(request.notices);
    const mine = new Set(
      (
        await this.mine(
          open.filter(each => asked.has(each.n)),
          caller,
        )
      ).map(each => each.n),
    );
    const at = this.ports.now();
    const { waitMinutes, why } = request;
    const isWait = waitMinutes !== undefined && why !== undefined;
    const file = await this.change(current =>
      mine.size === 0
        ? current
        : taken(current, mine, {
            by: caller.kind === 'ferret' ? caller.ferret : 'owner',
            at,
            ...(isWait ? { until: new Date(Date.parse(at) + waitMinutes * 60_000).toISOString(), why } : {}),
          }),
    );
    const mineNow = file.open.filter(each => mine.has(each.n));
    const over = file.over.filter(each => asked.has(each.n));
    const answered = new Set([...mineNow, ...over].map(each => each.n));
    return { taken: mineNow, over, unknown: [...asked].filter(n => !answered.has(n)) };
  }

  private async change(work: (file: PullNoticesFile) => PullNoticesFile): Promise<PullNoticesFile> {
    return await this.ports.serial.run(QUEUE, async () => {
      const file = await this.ports.read();
      const next = work(file);
      if (next !== file) await this.ports.keep(next);
      return next;
    });
  }

  /** Whose each notice is: of a task its owner and its holder, else the one that follows. */
  private async whose(notices: readonly PullNotice[]): Promise<(notice: PullNotice) => readonly string[]> {
    const tasks = await this.tasksOf(notices);
    return ({ task, follower }) => (task === undefined ? [follower ?? []].flat() : (tasks.get(task)?.ferrets ?? []));
  }

  private async tasksOf(notices: readonly PullNotice[]): Promise<ReadonlyMap<TaskId, NoticeTask>> {
    return await this.ports.tasksOf([...new Set(notices.flatMap(each => each.task ?? []))]);
  }

  /** The ferret a notice that is left was told to last, by the name the owner knows and can press; an id is no name for a person. */
  private async lastTold(notice: PullNotice): Promise<LastTold | undefined> {
    const last = lastOf(notice)?.step === 'owner' ? notice.told.findLast(({ step }) => step !== 'owner') : undefined;
    if (last === undefined) return undefined;
    const name = await this.ports.nameOf(last.to);
    return { name: name === last.to ? 'its ferret' : `:${name.replace(/^:/u, '')}`, at: last.at };
  }

  /** How the owner reads them, in the same order. */
  private async forOwner(notices: readonly PullNotice[]): Promise<readonly OwnerLine[]> {
    const tasks = await this.tasksOf(notices);
    const told = await Promise.all(notices.map(async each => await this.lastTold(each)));
    return notices.map((each, at) => {
      const last = lastOf(each);
      const isLeft = last?.step === 'owner' && isWaiting(each);
      const again = isLeft ? undefined : takenAgainSince(each);
      const line = ownerLine(each, {
        told: told[at],
        title: each.task === undefined ? undefined : tasks.get(each.task)?.title,
        story: isLeft ? 'nobody' : again === undefined ? undefined : 'again',
      });
      return {
        ...{ n: each.n, title: ownerTitle(each.url, told[at]), name: pullInTitle(each.url), line, url: each.url },
        ...(each.task === undefined ? {} : { task: each.task }),
        since: each.since ?? each.openedAt,
        at: again ?? last?.at ?? each.openedAt,
      };
    });
  }

  /** Whom each notice waits for now, `undefined`: everybody it could be is over for good. While nobody can tell, it is not in it, and the next beat asks again. */
  private async hearersOf(notices: readonly PullNotice[]): Promise<ReadonlyMap<number, string | undefined>> {
    const whose = await this.whose(notices);
    const nearest = new Map<string, Promise<string | undefined>>();
    const found = new Map<number, string | undefined>();
    for (const notice of notices) {
      try {
        let hearer: string | undefined;
        for (const from of whose(notice)) {
          const asked = nearest.get(from) ?? this.nearestThere(from);
          nearest.set(from, asked);
          hearer = await asked;
          if (hearer !== undefined) break;
        }
        found.set(notice.n, hearer);
      } catch {
        // Not all ferrets could be read yet.
      }
    }
    return found;
  }

  /** The nearest one there, `from` itself or, past `skip`, those above it. */
  private async nearestThere(from: string, skip = 0): Promise<string | undefined> {
    const line = await this.ports.lineage(skip === 0 ? await this.ports.spokenFor(from) : from);
    for (const ferret of line.slice(skip)) if (!(await this.ports.isOver(ferret))) return ferret;
    return undefined;
  }

  /** What each ferret was not told yet: all of it at once, as soon as the oldest has waited a moment. */
  private fresh(
    waiting: readonly PullNotice[],
    hearers: ReadonlyMap<number, string | undefined>,
  ): ReadonlyMap<string, readonly PullNotice[]> {
    const fresh = new Map<string, PullNotice[]>();
    for (const notice of waiting) {
      const to = hearers.get(notice.n);
      if (to !== undefined && !notice.told.some(each => each.to === to))
        fresh.set(to, [...(fresh.get(to) ?? []), notice]);
    }
    return fresh;
  }

  /** What waits for a ferret that is over, with nobody above it: only the owner is left. */
  private withNobody(
    waiting: readonly PullNotice[],
    hearers: ReadonlyMap<number, string | undefined>,
  ): readonly Step[] {
    return waiting
      .filter(each => each.told.length === 0 && hearers.has(each.n) && hearers.get(each.n) === undefined)
      .map(notice => ({ notice, next: 'owner', from: OWNER, lead: undefined }));
  }

  /** Every notice whose ferret had its time, with the step that comes now. */
  private async overdue(file: PullNoticesFile): Promise<readonly Step[]> {
    const steps: Step[] = [];
    const nowMs = this.nowMs();
    const [limitMs, startedMs] = [this.ports.limitMs(), this.startedMs];
    for (const notice of file.open.filter(isWaiting)) {
      const told = lastOf(notice);
      if (told === undefined || told.step === 'owner') continue;
      try {
        const [fate, ferret] = [await this.fateOf(told), await this.ports.doing(told.to)];
        const over = outOfTime({ told, fate, ferret, limitMs, startedMs, nowMs });
        if (over === undefined) continue;
        // The next one up, never one that was told already: the ladder ends at the top, and a ring in the lineage cannot hold a notice for ever.
        const above = await this.nearestThere(told.to, 1);
        const lead = above !== undefined && notice.told.some(each => each.to === above) ? undefined : above;
        steps.push({ notice, next: stepAfter(told.step, over.canWake, lead !== undefined), from: told.to, lead });
      } catch {
        // Nobody can tell how that ferret is: the next beat asks again.
      }
    }
    return steps;
  }

  /** Writes and sends one message for each ferret: what goes a step further, and with it, or once its oldest has waited a moment, what is new. */
  private async tell(fresh: ReadonlyMap<string, readonly PullNotice[]>, steps: readonly Step[]): Promise<void> {
    const lines = new Map<string, ToldLine[]>();
    const add = (to: string, line: ToldLine): void => void lines.set(to, [...(lines.get(to) ?? []), line]);
    const last = new Map<number, 'left' | 'passed'>();
    for (const { notice, next, from, lead } of steps) {
      if (next === 'again') add(from, { notice, step: next });
      else if (next === 'lead' && lead !== undefined)
        add(lead, { notice, step: next, of: await this.ports.nameOf(from) });
      // News that nobody reads is no matter of the owner's: it counts as taken, so the look does not hand it over as new.
      else last.set(notice.n, notice.once === true ? 'passed' : 'left');
    }
    for (const [to, notices] of fresh)
      if (lines.has(to) || notices.some(each => Math.abs(this.nowMs() - Date.parse(each.openedAt)) >= GATHER_MS))
        for (const notice of notices) add(to, { notice, step: 'first' });
    if (lines.size === 0 && last.size === 0) return;
    let tellings: readonly Telling[] = [];
    await this.change(file => {
      const wakes = wakesNow(file.wakes, this.nowMs());
      const open = new Map(file.open.filter(isWaiting).map(each => [each.n, each]));
      tellings = [...lines]
        .filter(([to]) => wakes.filter(each => each.to === to).length < WAKES_AN_HOUR)
        .map(([to, all]) => ({
          to,
          sendId: this.ports.mintSendId(),
          // One that was taken or is over since it was read is told to nobody.
          lines: all.filter(each => open.get(each.notice.n)?.told.length === each.notice.told.length),
        }))
        .filter(each => each.lines.length > 0);
      if (tellings.length === 0 && last.size === 0) return file;
      const added = tellings.map(each => ({ to: each.to, at: this.ports.now() }));
      return this.written({ ...file, wakes: [...wakes, ...added] }, tellings, last);
    });
    this.send(tellings);
  }

  private written(
    file: PullNoticesFile,
    tellings: readonly Telling[],
    last: ReadonlyMap<number, 'left' | 'passed'>,
  ): PullNoticesFile {
    const at = this.ports.now();
    const told = new Map<number, NoticeTold>();
    for (const { to, sendId, lines } of tellings)
      for (const { notice, step } of lines) told.set(notice.n, { step, to, at, sendId });
    for (const [n, how] of last) if (how === 'left') told.set(n, { step: 'owner', to: OWNER, at, sendId: OWNER });
    return {
      ...file,
      open: file.open.map(each => {
        if (!isWaiting(each)) return each;
        if (last.get(each.n) === 'passed') return { ...each, taken: { by: NOBODY, at } };
        const now = told.get(each.n);
        if (now === undefined) return each;
        return { ...each, told: now.step === 'first' ? [now] : [...each.told, now] };
      }),
    };
  }

  /** What only the owner is left for, and what a ferret takes again and again. */
  private async left(): Promise<readonly OwnerLine[]> {
    const { open } = await this.ports.read();
    return await this.forOwner(
      open.filter(each => (isWaiting(each) && lastOf(each)?.step === 'owner') || takenAgainSince(each) !== undefined),
    );
  }

  /** One item for each lead whose pull requests wait for the owner's merge, and one for what nobody took. */
  private async keepItems(left: readonly OwnerLine[], isEarly: boolean): Promise<void> {
    const merges = (await this.ports.read()).open.filter(isOwners);
    const hearers = await this.hearersOf(merges);
    // While nobody can tell whose they are, the items stay as they stand.
    if (merges.some(each => !hearers.has(each.n))) return;
    const byLead = new Map<string | undefined, OwnerLine[]>();
    for (const line of await this.forOwner(merges)) {
      const lead = hearers.get(line.n);
      byLead.set(lead, [...(byLead.get(lead) ?? []), line]);
    }
    const items: OwnerItem[] = [];
    const looked = new Map<string, NamedLook>();
    for (const [lead, lines] of byLead) {
      if (lead === undefined) {
        items.push({ about: 'merge', lines });
        continue;
      }
      // The ferret has asked for this merge itself: one thing stands before the owner once.
      const look = await this.namedBy(lead, lines);
      if (look === undefined) return;
      looked.set(lead, look);
      const others = lines.filter(each => !look.urls.has(each.url));
      if (others.length > 0) items.push({ about: 'merge', lead, lines: others });
    }
    this.named = looked;
    if (left.length > 0) items.push({ about: 'nobody', lines: left });
    const say = JSON.stringify([items, isEarly]);
    if (say !== this.itemsSay && (await this.ports.items(items, isEarly))) this.itemsSay = say;
  }

  /** What this ferret's own items name. They are read whole for it, so the same question is asked once a minute. */
  private async namedBy(lead: string, lines: readonly OwnerLine[]): Promise<NamedLook | undefined> {
    const key = lines.map(each => each.url).join(' ');
    const last = this.named.get(lead);
    if (last?.key === key && Math.abs(this.nowMs() - last.atMs) < NAMED_AGAIN_MS) return last;
    const urls = await this.ports.namedBy(lead, lines);
    return urls === undefined ? undefined : { key, atMs: this.nowMs(), urls };
  }

  private nowMs(): number {
    return Date.parse(this.ports.now());
  }

  private async fateOf({ to, sendId, heardAt }: Pick<NoticeTold, 'to' | 'sendId' | 'heardAt'>): Promise<NoticeFate> {
    return heardAt === undefined ? await this.ports.fateOf(to, sendId) : { kind: 'in', at: heardAt };
  }

  /** Keeps when each message went in, as soon as its record says so. */
  private async heard(file: PullNoticesFile): Promise<PullNoticesFile> {
    const open = new Map(
      file.open.filter(isWaiting).flatMap(each => {
        const last = lastOf(each);
        const isOpen =
          last !== undefined && last.step !== 'owner' && last.heardAt === undefined && last.unheard !== true;
        return isOpen ? [[last.sendId, last] as const] : [];
      }),
    );
    const heard = new Map<string, string>();
    for (const told of open.values()) {
      const fate = await this.fateOf(told);
      if (fate.kind === 'in') heard.set(told.sendId, fate.at);
    }
    if (heard.size === 0) return file;
    return await this.change(current => ({
      ...current,
      open: current.open.map(each => ({
        ...each,
        told: each.told.map(told => {
          const heardAt = heard.get(told.sendId);
          return heardAt === undefined ? told : { ...told, heardAt };
        }),
      })),
    }));
  }

  /** The messages that stand as told and that nobody has: a stop came between the writing and the sending. */
  private async unsent(waiting: readonly PullNotice[]): Promise<readonly Telling[]> {
    const recent = new Map<string, Telling>();
    for (const notice of waiting) {
      const last = lastOf(notice);
      if (last === undefined || last.step === 'owner' || last.unheard === true || last.heardAt !== undefined) continue;
      if (this.nowMs() - Date.parse(last.at) > RESEND_MS) continue;
      const others = recent.get(last.sendId)?.lines ?? [];
      recent.set(last.sendId, { to: last.to, sendId: last.sendId, lines: [...others, { notice, step: last.step }] });
    }
    const lost: Telling[] = [];
    for (const telling of recent.values()) if ((await this.fateOf(telling)).kind === 'absent') lost.push(telling);
    return lost;
  }

  /** Ends when no message is on its way any more. */
  async settled(): Promise<void> {
    await Promise.all(this.onTheWay.values());
  }

  /** Sends each message beside the others. One that fails is found by the next beat: nobody has a record of it, so it is sent again. */
  private send(tellings: readonly Telling[]): void {
    for (const telling of tellings) {
      if (this.onTheWay.has(telling.sendId)) continue;
      const sent = this.say(telling)
        .catch(() => undefined)
        .finally(() => this.onTheWay.delete(telling.sendId));
      this.onTheWay.set(telling.sendId, sent);
    }
  }

  private async say({ to, sendId, lines }: Telling): Promise<void> {
    const task = lines.find(each => each.notice.task !== undefined)?.notice.task;
    const how = await this.ports.send(to, noticeMessage(lines, this.ports.bin), sendId, task);
    if (how !== 'stopped') return;
    await this.change(file => ({
      ...file,
      open: file.open.map(each => ({
        ...each,
        told: each.told.map(told => (told.sendId === sendId ? { ...told, unheard: true as const } : told)),
      })),
    }));
  }

  /** A ferret answers for what it was told, for its own tasks and for those of the ferrets below it. */
  private async mine(notices: readonly PullNotice[], caller: BoardCaller): Promise<readonly PullNotice[]> {
    if (caller.kind !== 'ferret') return notices;
    const self = new Set([caller.ferret, await this.ports.spokenFor(caller.ferret)]);
    const whose = await this.whose(notices);
    const lines = new Map<string, readonly string[]>();
    const found: PullNotice[] = [];
    for (const notice of notices) {
      const above: string[] = notice.told.map(each => each.to);
      for (const from of whose(notice)) {
        const line = lines.get(from) ?? (await this.ports.lineage(from));
        lines.set(from, line);
        above.push(...line);
      }
      if (above.some(each => self.has(each))) found.push(notice);
    }
    return found;
  }
}
