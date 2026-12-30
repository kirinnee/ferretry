/**
 * THE NOTICES ABOUT PULL REQUESTS: whoever a pull request waits for is WOKEN and has to TAKE it (docs/board.md "A pull request waits for nobody"). Told is not
 * taken. The look at GitHub hands over what is true (`PullNotices`); everything after that is here.
 *
 * WHO HEARS IT is asked anew at each telling: the ferret that owns the task, and where that one has ended for good its own lead, and so on up; for a pull
 * request somebody follows, that ferret.
 *
 * WRITTEN FIRST, THEN SAID. The telling stands in the file with the name of its message before the message goes out, so a stop in between is repaired by the next
 * beat: the same name is the same message, and one that never arrived is sent again.
 */
import {
  NOTICE_TAKE_MS,
  type NoticeList,
  type NoticeTakeRequest,
  type NoticeTakeResponse,
  type NoticeTold,
  type PullNotice,
  type PullNoticesFile,
  type TaskId,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/index.ts';
import type { SerialRun } from '../projects/serial.ts';
import type { PullLook, PullNotices, PullOf } from '../pulls/types.ts';
import { heldOf, isWaiting, reconciled, reopened, taken } from './model.ts';
import { noticeMessage } from './words.ts';

const QUEUE = 'pull-notices';
/** How often it is looked who still waits. */
export const NOTICE_BEAT_MS = 20_000;
/** A new notice waits this long for others of the same ferret: one message for all. */
export const GATHER_MS = 60_000;
/** A message nobody has a record of is sent again, under its own name, for this long; then it counts as lost. */
export const RESEND_MS = 5 * 60_000;

/** What became of a message: `in` the ferret since `at`, still `waiting` to go in, `lost` on the way, or `absent`: nobody has it. */
export type NoticeFate =
  | { readonly kind: 'in'; readonly at: string }
  | { readonly kind: 'waiting' | 'lost' | 'absent' };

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
  readonly mintSendId: () => string;
  readonly now: () => string;
  readonly bin: string;
}

interface Telling {
  readonly to: string;
  readonly sendId: string;
  readonly notices: readonly PullNotice[];
}

const lastOf = (notice: PullNotice): NoticeTold | undefined => notice.told.at(-1);

export class Notices implements PullNotices {
  constructor(private readonly ports: NoticesPorts) {}

  async held(): Promise<readonly PullOf[]> {
    return heldOf(await this.ports.read());
  }

  async reconcile(looks: readonly PullLook[]): Promise<void> {
    await this.change(file => reconciled(file, looks, this.ports.now()));
  }

  /** One beat: what nobody has taken is told to the ferret it waits for. */
  async beat(): Promise<void> {
    const file = await this.change(current => reopened(current, Date.parse(this.ports.now())));
    if (!file.open.some(isWaiting) || !this.ports.canSend()) return;
    const hearers = await this.hearersOf(file.open.filter(isWaiting));
    const tellings = this.gathered(file, hearers);
    if (tellings.length > 0) await this.change(current => this.withTold(current, tellings));
    for (const telling of [...(await this.unsent(file)), ...tellings]) await this.say(telling);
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

  /** Whom each notice waits for now; one whose lead cannot be told apart yet is not in it, and the next beat asks again. */
  private async hearersOf(notices: readonly PullNotice[]): Promise<ReadonlyMap<number, string>> {
    const owners = await this.ports.ownersOf([...new Set(notices.flatMap(each => each.task ?? []))]);
    const nearest = new Map<string, Promise<string | undefined>>();
    const found = new Map<number, string>();
    for (const notice of notices) {
      const from = notice.task === undefined ? notice.follower : owners.get(notice.task);
      if (from === undefined) continue;
      const asked = nearest.get(from) ?? this.nearestThere(from);
      nearest.set(from, asked);
      const hearer = await asked;
      if (hearer !== undefined) found.set(notice.n, hearer);
    }
    return found;
  }

  private async nearestThere(from: string): Promise<string | undefined> {
    try {
      for (const ferret of await this.ports.lineage(await this.ports.spokenFor(from)))
        if (!(await this.ports.isOver(ferret))) return ferret;
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** One message for each ferret with something it was not told: all of it at once, as soon as the oldest has waited a moment. */
  private gathered(file: PullNoticesFile, hearers: ReadonlyMap<number, string>): readonly Telling[] {
    const nowMs = Date.parse(this.ports.now());
    const fresh = new Map<string, PullNotice[]>();
    for (const notice of file.open) {
      const to = hearers.get(notice.n);
      if (to !== undefined && notice.told[0]?.to !== to) fresh.set(to, [...(fresh.get(to) ?? []), notice]);
    }
    return [...fresh]
      .filter(([, notices]) => notices.some(each => Math.abs(nowMs - Date.parse(each.openedAt)) >= GATHER_MS))
      .map(([to, notices]) => ({ to, notices, sendId: this.ports.mintSendId() }));
  }

  private withTold(file: PullNoticesFile, tellings: readonly Telling[]): PullNoticesFile {
    const at = this.ports.now();
    const toldBy = new Map(tellings.flatMap(({ to, sendId, notices }) => notices.map(each => [each.n, { to, sendId }])));
    return {
      ...file,
      open: file.open.map(each => {
        const told = toldBy.get(each.n);
        return told === undefined || !isWaiting(each) ? each : { ...each, told: [{ ...told, at }] };
      }),
    };
  }

  /** The messages that stand as told and that nobody has: a stop came between the writing and the sending. */
  private async unsent(file: PullNoticesFile): Promise<readonly Telling[]> {
    const nowMs = Date.parse(this.ports.now());
    const recent = new Map<string, Telling>();
    for (const notice of file.open.filter(isWaiting)) {
      const last = lastOf(notice);
      if (last === undefined || last.unheard === true || nowMs - Date.parse(last.at) > RESEND_MS) continue;
      const others = recent.get(last.sendId)?.notices ?? [];
      recent.set(last.sendId, { to: last.to, sendId: last.sendId, notices: [...others, notice] });
    }
    const lost: Telling[] = [];
    for (const telling of recent.values())
      if ((await this.ports.fateOf(telling.to, telling.sendId)).kind === 'absent') lost.push(telling);
    return lost;
  }

  private async say({ to, sendId, notices }: Telling): Promise<void> {
    const task = notices.find(each => each.task !== undefined)?.task;
    const how = await this.ports.send(to, noticeMessage(notices, this.ports.bin), sendId, task);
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
