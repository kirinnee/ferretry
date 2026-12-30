import type { Cancel, Clock, Log } from '@ferretry/kernel/contract';
import type { LinkedWorker, Phone, RemotesApi, TreeNode } from '@ferretry/plugin-remotes/contract';
import {
  MAX_OPEN_PHONES,
  MAX_VIEWERS_PER_PHONE,
  PHONE_REFUSALS,
  type PhoneHolder,
  PhoneRefused,
  type PhoneView,
  type ViewerInput,
} from '../../contract/index.ts';
import { NewestPicture, type PhonePicture, type PictureSink } from './frame-policy.ts';
import { WorkerChannel } from './worker-channel.ts';

/** Who is acting: a person (the owner's app, `fy`, a paired device), or an agent (a ferret, through its tools: a later piece). */
export type Driver = 'person' | 'agent';

/**
 * Which screen is acting, as admission proved it (`device:<id>`, `host`, `anonymous`): the daemon decides who holds a
 * phone from this, never from anything a viewer says. Two tabs of one paired device are one viewer.
 */
export type ViewerId = string;
export const HOST_VIEWER: ViewerId = 'host';

/** One screen watching a phone. `ended` tells it the phone is over, with one sentence. */
export interface ViewerHandle {
  detach(): void;
}
export interface ViewerEnds {
  readonly sink: PictureSink;
  readonly ended: (sentence: string) => void;
}

interface OpenPhone {
  holder: PhoneHolder;
  /** Who took it over; set exactly while `holder` is `person`. */
  controller: ViewerId | undefined;
  /** The newest picture, kept so a screen that attaches late has something to draw at once. At most one, at most 1 MiB. */
  latest: PhonePicture | undefined;
  readonly viewers: Set<{ readonly feed: NewestPicture; readonly ends: ViewerEnds }>;
}

interface Linked {
  readonly worker: LinkedWorker;
  readonly channel: WorkerChannel;
  phones: Map<string, Phone>;
  readonly open: Map<string, OpenPhone>;
}

/**
 * The phones of every linked worker, and the screens open on them. Everything here is memory: a worker that disconnects takes
 * its phones, its open screens and its viewers with it (the viewers are told), and a restart starts empty (workers redial).
 *
 * WHAT A WORKER MAY SAY IS BOUNDED BY WHAT IT OFFERED: a phone of a kind the worker did not offer in its hello is not listed.
 * WHO MAY DRIVE: a person while nobody holds the phone, or the very screen that holds it; an agent only while nobody has
 * taken it over. The grant check is the route's (Gate); this class owns only the take-over rule.
 */
export class PhoneService {
  readonly #linked = new Map<string, Linked>();

  constructor(
    private readonly remotes: Pick<RemotesApi, 'linked' | 'onLinked' | 'offers'>,
    private readonly clock: Pick<Clock, 'after' | 'nowMs'>,
    private readonly log: Log,
    /** Told after the list a screen would read changed: a phone came, went, opened, closed or changed hands. */
    private readonly changed: () => void = () => undefined,
  ) {}

  /** Starts hearing workers link; workers already linked are taken up too. The cancel ends every channel. */
  start(): Cancel {
    const stop = this.remotes.onLinked(worker => this.#attach(worker));
    for (const worker of this.remotes.linked()) this.#attach(worker);
    return () => {
      stop();
      for (const linked of [...this.#linked.values()]) linked.channel.close();
    };
  }

  /** Every phone, as `by` sees it: only the screen that took a phone over is told `heldByYou`. */
  list(by: ViewerId = HOST_VIEWER): readonly PhoneView[] {
    return [...this.#linked.values()].flatMap(linked =>
      [...linked.phones.values()].map(phone => this.#view(linked, phone, by)),
    );
  }

  /** Starts a screen of a phone on its worker. Idempotent: an open phone stays as it is. */
  async open(workerId: string, phoneId: string, by: ViewerId = HOST_VIEWER): Promise<PhoneView> {
    const { linked, phone } = this.#phone(workerId, phoneId);
    if (!linked.open.has(phoneId)) {
      if (this.#openCount() >= MAX_OPEN_PHONES) throw new PhoneRefused(PHONE_REFUSALS.full);
      await this.#worker(linked, req => ({ t: 'open', req, phone: phoneId }));
      // The worker's answer took time: the phone may have been taken off its list or the link may have ended meanwhile.
      if (this.#linked.get(workerId) !== linked || !linked.phones.has(phoneId))
        throw new PhoneRefused(PHONE_REFUSALS.gone);
      if (!linked.open.has(phoneId)) {
        linked.open.set(phoneId, { holder: 'free', controller: undefined, latest: undefined, viewers: new Set() });
        this.changed();
      }
    }
    return this.#view(linked, phone, by);
  }

  /** Stops a phone's screen: its viewers are told, and the worker is asked to stop capturing. */
  async close(workerId: string, phoneId: string): Promise<void> {
    const { linked } = this.#phone(workerId, phoneId);
    if (!linked.open.has(phoneId)) return;
    this.#finish(linked, phoneId, 'This phone was closed.');
    await this.#worker(linked, req => ({ t: 'close', req, phone: phoneId }));
  }

  /**
   * Take over or hand back. Only the screen that holds the phone may hand it back, and nobody may take it from the screen
   * that holds it: a second screen is told so in a sentence. Taking over again, as the holder, changes nothing.
   */
  control(workerId: string, phoneId: string, act: 'take-over' | 'hand-back', by: ViewerId = HOST_VIEWER): PhoneHolder {
    const open = this.#opened(workerId, phoneId).open;
    if (open.holder === 'person' && open.controller !== by) throw new PhoneRefused(PHONE_REFUSALS.heldByOther);
    open.holder = act === 'take-over' ? 'person' : 'free';
    open.controller = act === 'take-over' ? by : undefined;
    this.changed();
    return open.holder;
  }

  async tree(workerId: string, phoneId: string, by: Driver): Promise<readonly TreeNode[]> {
    const { linked, open } = this.#opened(workerId, phoneId);
    this.#mayDrive(open, by);
    const answer = await this.#worker(linked, req => ({ t: 'tree', req, phone: phoneId }));
    return answer.t === 'tree' ? answer.nodes : [];
  }

  /** Touch, keys or text from a screen. Fire and forget: the worker's `ended` is how a bad phone is learned. */
  input(workerId: string, phoneId: string, by: Driver, input: ViewerInput, viewer: ViewerId = HOST_VIEWER): void {
    const { linked, open } = this.#opened(workerId, phoneId);
    this.#mayDrive(open, by);
    if (by === 'person' && open.holder === 'person' && open.controller !== viewer)
      throw new PhoneRefused(PHONE_REFUSALS.heldByOther);
    const { t: kind, ...rest } = input;
    linked.channel.send({ t: kind, phone: phoneId, ...rest } as never);
  }

  /** Attaches a screen: it is handed the newest picture at once, and every one after, newest wins. */
  attach(workerId: string, phoneId: string, ends: ViewerEnds): ViewerHandle {
    const { open } = this.#opened(workerId, phoneId);
    if (open.viewers.size >= MAX_VIEWERS_PER_PHONE) throw new PhoneRefused(PHONE_REFUSALS.watched);
    const viewer = { feed: new NewestPicture(ends.sink, this.clock), ends };
    open.viewers.add(viewer);
    if (open.latest !== undefined) viewer.feed.offer(open.latest);
    return {
      detach: () => {
        viewer.feed.close();
        open.viewers.delete(viewer);
      },
    };
  }

  #attach(worker: LinkedWorker): void {
    const linked: Linked = {
      worker,
      phones: new Map(),
      open: new Map(),
      channel: new WorkerChannel(worker, this.clock, this.log.child('devices'), {
        phones: message => this.#listed(linked, message.phones),
        ended: phone => this.#finish(linked, phone, 'The phone stopped.'),
        picture: picture => this.#picture(linked, picture),
        over: () => {
          for (const phone of [...linked.open.keys()]) this.#finish(linked, phone, 'The worker disconnected.');
          if (this.#linked.get(worker.id) === linked) this.#linked.delete(worker.id);
          this.changed();
        },
      }),
    };
    this.#linked.set(worker.id, linked);
  }

  /** The worker's whole list, kept to what its hello offered; a phone that left it ends its screen. */
  #listed(linked: Linked, phones: readonly Phone[]): void {
    const offered = this.remotes.offers(linked.worker.id) ?? [];
    const kept = phones.filter(phone => offered.includes(phone.kind));
    if (kept.length !== phones.length)
      this.log.warn('a worker listed phones it did not offer', { worker: linked.worker.id });
    linked.phones = new Map(kept.map(phone => [phone.id, phone]));
    for (const id of [...linked.open.keys()])
      if (!linked.phones.has(id)) this.#finish(linked, id, 'The phone stopped.');
    this.changed();
  }

  /** A picture is kept (newest only) and shown only for a phone this machine opened: a worker cannot push pictures unasked. */
  #picture(linked: Linked, picture: { phone: string; width: number; height: number; jpeg: Uint8Array }): void {
    const open = linked.open.get(picture.phone);
    if (open === undefined) return;
    const shown: PhonePicture = { width: picture.width, height: picture.height, jpeg: picture.jpeg };
    open.latest = shown;
    for (const viewer of open.viewers) viewer.feed.offer(shown);
  }

  #finish(linked: Linked, phoneId: string, sentence: string): void {
    const open = linked.open.get(phoneId);
    if (open === undefined) return;
    linked.open.delete(phoneId);
    for (const viewer of [...open.viewers]) {
      viewer.feed.close();
      viewer.ends.ended(sentence);
    }
    open.viewers.clear();
    open.latest = undefined;
    this.changed();
  }

  async #worker(linked: Linked, build: Parameters<WorkerChannel['ask']>[0]) {
    const answer = await linked.channel.ask(build);
    if (answer.t === 'result' && !answer.ok) throw new PhoneRefused(PHONE_REFUSALS.refused, answer.sentence);
    return answer;
  }

  #mayDrive(open: OpenPhone, by: Driver): void {
    if (by === 'agent' && open.holder === 'person') throw new PhoneRefused(PHONE_REFUSALS.takenOver);
  }

  #phone(workerId: string, phoneId: string): { linked: Linked; phone: Phone } {
    const linked = this.#linked.get(workerId);
    if (linked === undefined) throw new PhoneRefused(PHONE_REFUSALS.noWorker);
    const phone = linked.phones.get(phoneId);
    if (phone === undefined) throw new PhoneRefused(PHONE_REFUSALS.noPhone);
    return { linked, phone };
  }

  #opened(workerId: string, phoneId: string): { linked: Linked; open: OpenPhone } {
    const { linked } = this.#phone(workerId, phoneId);
    const open = linked.open.get(phoneId);
    if (open === undefined) throw new PhoneRefused(PHONE_REFUSALS.notOpen);
    return { linked, open };
  }

  #openCount(): number {
    let count = 0;
    for (const linked of this.#linked.values()) count += linked.open.size;
    return count;
  }

  #view(linked: Linked, phone: Phone, by: ViewerId): PhoneView {
    const open = linked.open.get(phone.id);
    return {
      ...phone,
      worker: linked.worker.id,
      workerName: linked.worker.name,
      open: linked.open.has(phone.id),
      holder: open?.holder ?? 'free',
      heldByYou: open?.holder === 'person' && open.controller === by,
    };
  }
}
