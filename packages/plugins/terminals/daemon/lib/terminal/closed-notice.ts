import type { SurfaceOpener } from '../../../contract/index.ts';

/**
 * Who closed a terminal, decided by the daemon from the caller's credential (Gate's standing), never from the request:
 * the owner (a person, or a device of theirs), a ferret acting through its own token, or the Warden.
 */
export type TerminalClosedBy =
  | { readonly by: 'owner' }
  | { readonly by: 'ferret'; readonly sessionId: string }
  | { readonly by: 'warden' };

/**
 * Who closed, from facts Gate already decided about the caller: the Warden's own credential is the Warden; a ferret acting
 * through its own token is that ferret; any other agent (an admin token standing in for one, with no ferret behind it) is the
 * ferret whose terminal it is; a person or a device of theirs is the owner. Only an OWNER close is ever told to the ferret.
 */
export function terminalClosedBy(caller: {
  readonly warden: boolean;
  readonly ferret: string | undefined;
  readonly agent: boolean;
  readonly terminalOwner: string;
}): TerminalClosedBy {
  if (caller.warden) return { by: 'warden' };
  if (caller.ferret !== undefined) return { by: 'ferret', sessionId: caller.ferret };
  return caller.agent ? { by: 'ferret', sessionId: caller.terminalOwner } : { by: 'owner' };
}

/** The one sentence a ferret is told when the owner closes a terminal it opened: a name, never a command or output. */
export const closedNoticeText = (name: string): string => `The owner closed your terminal ${name}.`;

/** The terminal as it stands before the close: what the notice needs and nothing else. */
export interface ClosingTerminal {
  readonly name?: string | undefined;
  readonly title: string;
  readonly openedBy?: SurfaceOpener | undefined;
}

export interface ClosedNoticePorts {
  /** The terminal before it goes; rejects when there is none. */
  readonly terminal: (ferret: string, terminalId: string) => Promise<ClosingTerminal>;
  /** Whether the ferret can be told without being started again: a stopped ferret is never revived by a notice. */
  readonly live: (ferret: string) => Promise<boolean>;
  /** Hands the one sentence to the ferret's mailbox under this id; the same id is never delivered twice. */
  readonly tell: (ferret: string, sendId: string, message: string) => Promise<void>;
}

/**
 * THE OWNER-CLOSED NOTICE. When the OWNER closes a terminal a ferret opened, that ferret hears it ONCE, so it does not retry
 * blindly. Never for the ferret's own close, the Warden's, or a terminal the owner opened (or nobody recorded).
 *
 * Told at most once, three ways: the notice goes only after a close that happened (a repeat finds no terminal and says
 * nothing); a close already in flight for the same terminal claims it, so an overlapping one says nothing; and the send id is
 * the terminal's own, so the mailbox keeps one record however often it is asked. A notice that cannot be delivered never
 * fails the close: the terminal is already gone and the owner's act stands.
 */
export class ClosedNotices {
  private readonly claimed = new Set<string>();

  constructor(private readonly ports: ClosedNoticePorts) {}

  /** Runs `close`, then tells the opening ferret when the owner was the one closing. Rethrows whatever `close` threw. */
  async closing(
    ferret: string,
    terminalId: string,
    closedBy: TerminalClosedBy | undefined,
    close: () => Promise<void>,
  ): Promise<void> {
    if (closedBy?.by !== 'owner') return await close();
    const before = await this.ports.terminal(ferret, terminalId).catch(() => undefined);
    const opener = before?.openedBy;
    const key = `${ferret}\n${terminalId}`;
    if (before === undefined || opener?.by !== 'agent' || this.claimed.has(key)) return await close();
    this.claimed.add(key);
    try {
      await close();
      await this.tell(opener.sessionId, ferret, terminalId, before.name ?? before.title);
    } finally {
      this.claimed.delete(key);
    }
  }

  /** Best-effort: the terminal is already closed, so a ferret that cannot be told never turns the owner's act into a failure. */
  private async tell(target: string, ferret: string, terminalId: string, name: string): Promise<void> {
    try {
      if (await this.ports.live(target))
        await this.ports.tell(target, `terminal-closed-${ferret}-${terminalId}`, closedNoticeText(name));
    } catch {
      // Nothing to do: see above.
    }
  }
}
