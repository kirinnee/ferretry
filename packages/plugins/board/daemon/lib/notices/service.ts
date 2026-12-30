/**
 * THE NOTICES ABOUT PULL REQUESTS: whoever a pull request waits for is WOKEN and has to TAKE it (docs/board.md "A pull request waits for nobody"). Told is not
 * taken. The look at GitHub hands over what is true (`PullNotices`); everything after that is here.
 *
 * WHO HEARS IT is asked anew at each telling: the ferret that owns the task, and where that one has ended for good its own lead, and so on up; for a pull
 * request somebody follows, that ferret.
 *
 * WHO DOES NOT TAKE IT in time is told once more, then its lead is, and at the very end the owner reads it on one item (`way-up.ts`). The Warden says which step
 * comes while it is there (`way`); while it is not, the same steps are taken here. One ferret gets one message for everything, and only so many in an hour: what
 * is held back stays open and goes with the next free place.
 *
 * WRITTEN FIRST, THEN SAID. The telling stands in the file with the name of its message before the message goes out, so a stop in between is repaired by the next
 * beat: the same name is the same message, and one that never arrived is sent again.
 */
import {
  NOTICE_TAKE_MS,
  type NoticeList,
  type NoticeTakeRequest,
  type NoticeTakeResponse,
  type NoticeStep,
  type NoticeTold,
  type PullNotice,
  type PullNoticeLeft,
  type PullNoticesFile,
  type PullNoticesWay,
  type TaskId,
} from '../../../contract/index.ts';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { BoardCaller } from '../board/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import type { PullLook, PullNotices, PullOf } from '../pulls/types.ts';
import { heldOf, isWaiting, reconciled, reopened, taken, withoutThese } from './model.ts';
import { type FerretNow, type NoticeFate, outOfTime, RESEND_MS, stepAfter, WAKES_AN_HOUR, wakesNow } from './way-up.ts';
import { noticeMessage, type ToldLine } from './words.ts';

const QUEUE = 'pull-notices';
/** How often it is looked who still waits. */
export const NOTICE_BEAT_MS = 20_000;
/** A new notice waits this long for others of the same ferret: one message for all. */
export const GATHER_MS = 60_000;
/** The Warden asks every minute; one that did not ask for this long is not there. */
export const WARDEN_AWAY_MS = 3 * 60_000;
/** The name in the file for the last step: the owner reads an item and gets no message. */
const OWNER = 'owner';

export interface NoticesPorts {
  readonly serial: SerialRun;
  readonly read: () => Promise<PullNoticesFile>;
  readonly keep: (file: PullNoticesFile) => Promise<void>;
  /** The ferret that owns each task; one that is gone is not in it. */
  readonly ownersOf: (tasks: readonly TaskId[]) => Promise<ReadonlyMap<TaskId, string>>;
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
  /** Keeps the one item of the owner, where no Warden does: what is left now, and nothing closes it. `false`: it was refused. */
  readonly item: (left: readonly PullNoticeLeft[]) => Promise<boolean>;
  readonly mintSendId: () => string;
  readonly now: () => string;
  readonly bin: string;
}

interface Telling {
  readonly to: string;
  readonly sendId: string;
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
  private readonly startedMs: number;
  /** When the Warden last asked; a daemon that has just started gives it the time to come. */
  private askedMs: number;
  /** What the owner's item says now, by the look that wrote it. */
  private itemSays: string | undefined;

  constructor(private readonly ports: NoticesPorts) {
    this.startedMs = Date.parse(ports.now());
    this.askedMs = this.startedMs;
  }

  /** The way up, as the Warden sees it. */
  readonly way: PullNoticesWay = {
    due: async () => {
      this.askedMs = this.nowMs();
      return (await this.overdue(await this.ports.read())).map(({ notice, from, next }) => ({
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

  async held(): Promise<readonly PullOf[]> {
    return heldOf(await this.ports.read());
  }

  async reconcile(looks: readonly PullLook[]): Promise<void> {
    await this.change(file => reconciled(file, looks, this.ports.now()));
  }

  /** One beat: what nobody has taken is told to the ferret it waits for, and where no Warden looks, whose time is over goes one step further. */
  async beat(): Promise<void> {
    const file = await this.change(current => reopened(current, this.nowMs()));
    const waiting = file.open.filter(isWaiting);
    const isAlone = Math.abs(this.nowMs() - this.askedMs) >= WARDEN_AWAY_MS;
    if (waiting.length > 0 && this.ports.canSend()) {
      for (const telling of await this.unsent(waiting)) await this.say(telling);
      const hearers = await this.hearersOf(waiting);
      const fresh = this.fresh(waiting, hearers);
      const isFresh = new Set([...fresh.values()].flat().map(each => each.n));
      const steps = isAlone ? (await this.overdue(file)).filter(each => !isFresh.has(each.notice.n)) : [];
      await this.tell(fresh, [...steps, ...this.withNobody(waiting, hearers)]);
    }
    await this.keepItem(isAlone ? await this.left() : []);
  }

  /** The notices of this ferret, and of those below it; a person sees them all. */
  async list(caller: BoardCaller): Promise<NoticeList> {
    const { open } = await this.ports.read();
    return { at: this.ports.now(), notices: [...(await this.mine(open, caller))] };
  }

  async take(request: NoticeTakeRequest, caller: BoardCaller): Promise<NoticeTakeResponse> {
    const { open } = await this.ports.read();
    const asked = new Set(request.notices);
    const mine = new Set((await this.mine(open.filter(each => asked.has(each.n)), caller)).map(each => each.n));
    const at = this.ports.now();
    const lasts = request.waitMinutes === undefined ? NOTICE_TAKE_MS : request.waitMinutes * 60_000;
    const file = await this.change(current =>
      mine.size === 0
        ? current
        : taken(current, mine, {
            by: caller.kind === 'ferret' ? caller.ferret : 'owner',
            at,
            until: new Date(Date.parse(at) + lasts).toISOString(),
            ...(request.why === undefined ? {} : { why: request.why }),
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

  /** Whom each notice waits for now, `undefined`: everybody it could be is over for good. While nobody can tell, it is not in it, and the next beat asks again. */
  private async hearersOf(notices: readonly PullNotice[]): Promise<ReadonlyMap<number, string | undefined>> {
    const owners = await this.ports.ownersOf([...new Set(notices.flatMap(each => each.task ?? []))]);
    const nearest = new Map<string, Promise<{ readonly is: string | undefined } | undefined>>();
    const found = new Map<number, string | undefined>();
    for (const notice of notices) {
      const from = notice.task === undefined ? notice.follower : owners.get(notice.task);
      if (from === undefined) continue;
      const asked =
        nearest.get(from) ??
        this.nearestThere(from).then(
          is => ({ is }),
          () => undefined,
        );
      nearest.set(from, asked);
      const hearer = await asked;
      if (hearer !== undefined) found.set(notice.n, hearer.is);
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
      if (to !== undefined && !notice.told.some(each => each.to === to)) fresh.set(to, [...(fresh.get(to) ?? []), notice]);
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
        const [fate, ferret] = [await this.ports.fateOf(told.to, told.sendId), await this.ports.doing(told.to)];
        const over = outOfTime({ told, fate, ferret, limitMs, startedMs, nowMs });
        if (over === undefined) continue;
        const lead = await this.nearestThere(told.to, 1);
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
    const last = new Map<number, 'left' | 'over'>();
    for (const { notice, next, from, lead } of steps) {
      if (next === 'again') add(from, { notice, step: next });
      else if (next === 'lead' && lead !== undefined)
        add(lead, { notice, step: next, of: await this.ports.nameOf(from) });
      // News that nobody reads is no matter of the owner's.
      else last.set(notice.n, notice.once === true ? 'over' : 'left');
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
    for (const telling of tellings) await this.say(telling);
  }

  private written(
    file: PullNoticesFile,
    tellings: readonly Telling[],
    last: ReadonlyMap<number, 'left' | 'over'>,
  ): PullNoticesFile {
    const at = this.ports.now();
    const told = new Map<number, NoticeTold>();
    for (const { to, sendId, lines } of tellings)
      for (const { notice, step } of lines) told.set(notice.n, { step, to, at, sendId });
    for (const [n, how] of last) if (how === 'left') told.set(n, { step: 'owner', to: OWNER, at, sendId: OWNER });
    const kept = withoutThese(
      file,
      file.open.filter(each => isWaiting(each) && last.get(each.n) === 'over'),
      at,
    );
    return {
      ...kept,
      open: kept.open.map(each => {
        const now = told.get(each.n);
        if (now === undefined || !isWaiting(each)) return each;
        return { ...each, told: now.step === 'first' ? [now] : [...each.told, now] };
      }),
    };
  }

  /** What only the owner is left for. */
  private async left(): Promise<readonly PullNoticeLeft[]> {
    const left = (await this.ports.read()).open.filter(each => isWaiting(each) && lastOf(each)?.step === 'owner');
    return left.map(({ n, pull, line, openedAt, since }) => ({ n, line: `${pull}: ${line}`, since: since ?? openedAt }));
  }

  private async keepItem(left: readonly PullNoticeLeft[]): Promise<void> {
    const says = JSON.stringify(left);
    if (says === this.itemSays) return;
    if (await this.ports.item(left)) this.itemSays = says;
  }

  private nowMs(): number {
    return Date.parse(this.ports.now());
  }

  /** The messages that stand as told and that nobody has: a stop came between the writing and the sending. */
  private async unsent(waiting: readonly PullNotice[]): Promise<readonly Telling[]> {
    const recent = new Map<string, Telling>();
    for (const notice of waiting) {
      const last = lastOf(notice);
      if (last === undefined || last.step === 'owner' || last.unheard === true) continue;
      if (this.nowMs() - Date.parse(last.at) > RESEND_MS) continue;
      const others = recent.get(last.sendId)?.lines ?? [];
      recent.set(last.sendId, { ...last, lines: [...others, { notice, step: last.step }] });
    }
    const lost: Telling[] = [];
    for (const telling of recent.values())
      if ((await this.ports.fateOf(telling.to, telling.sendId)).kind === 'absent') lost.push(telling);
    return lost;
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
    const owners = await this.ports.ownersOf([...new Set(notices.flatMap(each => each.task ?? []))]);
    const lines = new Map<string, readonly string[]>();
    const found: PullNotice[] = [];
    for (const notice of notices) {
      const from = notice.task === undefined ? notice.follower : owners.get(notice.task);
      const line = from === undefined ? [] : (lines.get(from) ?? (await this.ports.lineage(from)));
      if (from !== undefined) lines.set(from, line);
      if ([...line, ...notice.told.map(each => each.to)].some(each => self.has(each))) found.push(notice);
    }
    return found;
  }
}
