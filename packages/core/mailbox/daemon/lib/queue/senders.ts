import type { SendMessageRequest } from '../delivery/service.ts';
import { QueueingSends, type QueueingSendsPorts } from './queueing-sends.ts';

/** Who is speaking, as the send path flags it: at most one daemon producer, or none (an owner or a ferret). */
export interface SenderFlags {
  /** The Warden is speaking. */
  readonly warden?: true | undefined;
  /** Agenda's turn-end check is speaking. */
  readonly agenda?: true | undefined;
  /** The loops runner is speaking. */
  readonly loops?: true | undefined;
  /** The Board is speaking. */
  readonly board?: true | undefined;
  /** The daemon's own failed-send notice. */
  readonly notice?: true | undefined;
  /** The terminals plugin is speaking (also a `notice`): its chip reads Terminals. */
  readonly terminals?: true | undefined;
  /** Git accounts is speaking (also a `notice`): its chip reads Git accounts. */
  readonly gitAccounts?: true | undefined;
  /** The session monitor is waking a ferret whose declared wait ended. */
  readonly monitor?: true | undefined;
  /** Who the request says it is: a part of Ferretry sending in the owner's name (`{ kind: 'owner', feature }`) is a person's send that says so. */
  readonly by?: { readonly kind: string; readonly feature?: string | undefined } | undefined;
  /** An agent's credential that names no ferret: the daemon's, never a person's. */
  readonly unnamedAgent: boolean;
}

/**
 * THE TEN WAYS A MESSAGE GETS INTO THE QUEUE, one {@link QueueingSends} per producer, so each is told apart by its sender
 * chip (Ferretry · Warden, Agenda, Loops, Board, Delivery, Terminals, Git accounts, Monitor) and a message to a ferret the owner is chatting with keeps the direct
 * path it always took. The Warden, Agenda, the loops runner, the daemon's notices and the monitor's wake are the daemon's own; an owner's
 * message is a person's.
 */
export class Senders {
  private readonly owner: QueueingSends;
  private readonly warden: QueueingSends;
  private readonly agenda: QueueingSends;
  private readonly loops: QueueingSends;
  private readonly board: QueueingSends;
  private readonly notice: QueueingSends;
  private readonly terminals: QueueingSends;
  private readonly gitAccounts: QueueingSends;
  private readonly monitor: QueueingSends;
  /**
   * An agent's credential that names no ferret (the Warden's or Agenda's token over the route, which carries no flag): it is
   * the daemon's, never a person's, so it never takes the owner's lane.
   */
  private readonly unnamed: QueueingSends;

  /** The owner's lane for each part of Ferretry that sends in the owner's name (Board, Asks…): the same lane, its author named. */
  private readonly named = new Map<string, QueueingSends>();

  constructor(private readonly ports: QueueingSendsPorts) {
    this.owner = new QueueingSends(ports, 'human');
    this.warden = new QueueingSends(ports, 'daemon', 'Warden');
    this.agenda = new QueueingSends(ports, 'daemon', 'Agenda');
    this.loops = new QueueingSends(ports, 'daemon', 'Loops');
    this.board = new QueueingSends(ports, 'daemon', 'Board');
    this.notice = new QueueingSends(ports, 'daemon', 'Delivery');
    this.terminals = new QueueingSends(ports, 'daemon', 'Terminals');
    this.gitAccounts = new QueueingSends(ports, 'daemon', 'Git accounts');
    this.monitor = new QueueingSends(ports, 'daemon', 'Monitor');
    this.unnamed = new QueueingSends(ports, 'daemon');
  }

  /** The producer a request is from, by the flag it carries; no flag and a named sender is the owner's. */
  pick(flags: SenderFlags): { send(request: SendMessageRequest): ReturnType<QueueingSends['send']> } {
    if (flags.warden === true) return this.warden;
    if (flags.agenda === true) return this.agenda;
    if (flags.loops === true) return this.loops;
    if (flags.board === true) return this.board;
    if (flags.monitor === true) return this.monitor;
    if (flags.terminals === true) return this.terminals;
    if (flags.gitAccounts === true) return this.gitAccounts;
    if (flags.notice === true) return this.notice;
    if (flags.unnamedAgent) return this.unnamed;
    const feature = flags.by?.kind === 'owner' ? flags.by.feature : undefined;
    if (feature === undefined) return this.owner;
    const known = this.named.get(feature) ?? new QueueingSends(this.ports, 'human', feature);
    this.named.set(feature, known);
    return known;
  }
}
