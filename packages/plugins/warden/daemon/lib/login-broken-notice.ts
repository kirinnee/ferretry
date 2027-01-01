import { NOTICE_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { MachineAgendaPort } from './machine-notices.ts';
import { clipAtWord } from './protocol.ts';
import { dayTimeOf, OWNER_ZONE } from './time.ts';

/** The ref of the one machine item of a login whose new program ended at its start: by the LOGIN, never by a ferret (it may be stopped). */
export const loginBrokenRef = (login: string): string => `warden:login-broken:${login}`;

/**
 * A login a moved ferret gave no sign of life on, as ONE machine item per login. It hangs on no ferret: the ferret that found it may be
 * stopped or gone, and the list of ferrets that wait for a login never shows a stopped one. It closes when a move there works, or
 * when the hour the Warden leaves the login alone is over.
 */
export class LoginBrokenNotices {
  constructor(
    private readonly machine: MachineAgendaPort,
    private readonly nowIso: () => string,
    /** The zone the owner's devices reported; Pacific when none did. */
    private readonly zone: () => string | undefined = () => undefined,
  ) {}

  /** `wrapper` is the login's name as the owner knows it; `untilMs` is when the Warden looks at it again; `ferret` is the one that was moved there. */
  async raise(
    login: string,
    wrapper: string,
    untilMs: number,
    ferret?: string,
    more = 0,
    again = 0,
    /** False: nobody waits on the login any more (the ferrets moved there have gone on to other logins): the words say nothing of a stopped ferret. */
    waits = true,
  ): Promise<void> {
    // A login's name may hold 64 characters and a title 50: the name is cut in the TITLE alone, the lines below keep it whole.
    const ending = ' did not start';
    // The first ferret is named, the others are counted: a stopped ferret is on no list, so this line is the one place that says there are more.
    const who = clipAtWord(ferret ?? 'A ferret', 40);
    const others =
      more > 0
        ? ferret === undefined
          ? ` ${String(more)} that ended on it wait.`
          : ` ${String(more)} more that ended on it wait too.`
        : '';
    const title = `${clipAtWord(wrapper, NOTICE_TITLE_LENGTH - ending.length)}${ending}`;
    // One member, the login at this strike: without a member Asks counts nothing as news and raises NOTHING. A later strike of the same
    // login (after its hour) is a new episode, so it is news again even when the owner closed the earlier one.
    await this.machine.raiseOrUpdate(
      loginBrokenRef(login),
      {
        title,
        subject: title,
        why: `${who} was moved to ${clipAtWord(wrapper, 50)} by the Warden and gave no sign of life at its start.${others}`,
        context: `The Warden leaves ${wrapper} alone until ${dayTimeOf(untilMs, this.zone() ?? OWNER_ZONE)}; ferrets that hit a limit go to other logins meanwhile. ${
          waits
            ? `${ferret === undefined && more > 0 ? `${String(more)} that ended on it wait` : `${ferret ?? 'The ferret that was moved there'} has stopped${more > 0 ? `, and ${String(more)} more wait` : ''}`}; the Warden moves ${more > 0 ? 'them' : 'it'} on to another login as soon as one can take ${more > 0 ? 'them' : 'it'}.`
            : 'The ferrets that were moved there have gone on to other logins.'
        }`,
        howToResolve: `Nothing to answer. Check ${wrapper} or sign in to it again. You can still move a ferret there yourself.`,
        waitingSince: this.nowIso(),
        premise: 'The owner let the Warden move ferrets that hit a limit to another login.',
        notice: true,
        kind: 'info',
      },
      // `again`: the item comes back after a question that stood for it was closed; it is news again, and the owner's earlier close does not hide it.
      [again === 0 ? `${login}#${untilMs}` : `${login}#${untilMs}#${String(again)}`],
    );
  }

  async clear(login: string, why: string): Promise<void> {
    await this.machine.resolve(loginBrokenRef(login), why);
  }
}
