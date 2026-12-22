/**
 * Codex runs none of Ferretry's hooks until a person trusts them in Codex's own screen ("Hooks need review"; design: screens ›
 * Case 14). Warden never answers that screen with a yes and never writes a trust mark. What it does, from the STATE of the fleet
 * on each look (never from a hook report):
 *
 * - ONE standing notice per Codex login is raised when a ferret on that login first shows the screen. It never closes by itself:
 *   it stays until the owner dismisses it, and a dismissed one is raised again only when the screen is seen again on a Pacific
 *   day LATER than the day it was dismissed (the day of the last raise is remembered per login; the dismissal's own day is read
 *   from the notice, and a notice that cannot be read is not raised again that look);
 * - a ferret that works alone is left on the screen until its login's notice has been durably raised, then the screen is declined
 *   (hooks stay off, nothing is trusted); a failed raise declines nothing and the next look tries again;
 * - a ferret whose login is unknown asks nothing and is declined nowhere.
 *
 * Every look goes through ONE serial queue. The feature is checked armed right before each notice write; a write already started
 * is finished (its record is kept) and nothing new starts after.
 */
import type { DialogInventory } from './dialog-watch.ts';
import { SerialQueue } from './serial-queue.ts';
import { pacificDayOf } from './time.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from './machine-notices.ts';

/** The kind Codex's review screen is read as (`dialog.kind`); no harness is named here, only the screen. */
export const HOOKS_REVIEW_KIND = 'hooks-review';

const REF_PREFIX = 'warden:hooks-trust:';

/** Where the last raise of each login is kept: one `login|YYYY-MM-DD` (Pacific day) per login (a set, not an agenda item). */
export const HOOKS_ASKED_REF = 'warden:hooks-trust';

/** The ask's raise key: one per login. A login name outside the key alphabet is spelled with `_`. */
export const hooksTrustRef = (login: string): string => `${REF_PREFIX}${login.replaceAll(/[^A-Za-z0-9_.-]/gu, '_')}`;

/** What the owner is told: what is asked, why it matters, and the exact way to answer it in Codex itself. */
export function hooksTrustAsk(login: string): MachineRaise {
  return {
    title: `Trust Ferretry's hooks in Codex? (login ${login})`,
    subject: `Codex is waiting for you to trust Ferretry's hooks on login ${login}`,
    why: "Codex does not run Ferretry's hooks until a person trusts them in Codex's own screen. Until then the signals those hooks send (a turn ended, it is waiting for you) are lost. Warden never answers that screen with a yes for you. Your yes counts for that one Codex session only: Ferretry does not yet know whether it carries to the other ferrets on this login. Look at the hooks Codex shows before you trust them.",
    howToResolve:
      'Start a Codex ferret on this login that you drive yourself. At its start Codex shows "Hooks need review": read the hooks it lists, then press 2, "Trust all and continue", if you trust them. In a Codex that is already running, type /hooks to review them there. This stays until you dismiss it; if you dismiss it and a Codex ferret on this login shows that screen on a later day, it is raised again.',
    notice: true,
  };
}

/** The dialogs the ordinary dialog look handles: everything but the review screen, which is this module's alone. */
export const apartFromHooksReview = (inventory: DialogInventory): DialogInventory => ({
  ...inventory,
  dialogs: inventory.dialogs.filter(each => each.dialog.kind !== HOOKS_REVIEW_KIND),
});

/** One ferret showing the review screen, as the look reads it. */
export interface HooksScreen {
  readonly ferret: string;
  /** The login it runs on; `undefined` when that cannot be read (then nothing is asked). */
  readonly login: string | undefined;
  /** Whether it works alone (its screen may be declined) rather than being driven by a person. */
  readonly autonomous: boolean;
}

export interface HooksTrustPorts {
  notices: Pick<MachineAgendaPort, 'raiseOrUpdate' | 'standing'>;
  /** The last raise of each login. */
  listed: ListedNoticesStore;
  journal(type: string, data: Readonly<Record<string, string>>): void;
  /** Whether the feature is still armed: asked right before every notice write, so nothing new is written once disarming starts. */
  armed(): boolean;
  nowMs(): number;
}

const SEPARATOR = '|';

/** The day each login was last raised on, from the stored `login|day` entries (an entry that does not read is ignored). */
function lastRaised(stored: ReadonlySet<string>): Map<string, string> {
  const days = new Map<string, string>();
  for (const entry of stored) {
    const at = entry.lastIndexOf(SEPARATOR);
    if (at > 0) days.set(entry.slice(0, at), entry.slice(at + 1));
  }
  return days;
}

export class HooksTrust {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: HooksTrustPorts) {}

  /** The Pacific day the cooldown of a login's notice runs from, or `unreadable` when its standing could not be read. */
  private async cooldownFrom(login: string, raisedDay: string): Promise<string> {
    try {
      const standing = await this.ports.notices.standing?.(hooksTrustRef(login));
      if (standing === undefined || standing.open || standing.closedAtMs === undefined) return raisedDay;
      const dismissed = pacificDayOf(standing.closedAtMs);
      return dismissed > raisedDay ? dismissed : raisedDay;
    } catch {
      this.ports.journal('warden.hooks_trust_standing_unreadable', { login });
      return 'unreadable';
    }
  }

  /**
   * One look at the screens standing now (none when Warden is off). Raises the notice of each login whose screen stands and which
   * was not raised today, and answers the autonomous ferrets whose screen may now be declined: their login was raised before.
   */
  look(screens: readonly HooksScreen[]): Promise<readonly string[]> {
    return this.queue.run(async () => {
      const raised = lastRaised(await this.ports.listed.read(HOOKS_ASKED_REF));
      const today = pacificDayOf(this.ports.nowMs());
      const standing = new Set(
        screens.flatMap(screen => (screen.login === undefined || screen.login === '' ? [] : [screen.login])),
      );
      for (const login of standing) {
        if (raised.get(login) === today) continue;
        if (!this.ports.armed()) break;
        const before = raised.get(login);
        // The cooldown runs from the later of the last raise and the owner's dismissal: a notice dismissed today is never
        // reopened today, whatever day it was raised on. A notice that cannot be read is left as it is until the next look.
        const since = before === undefined ? undefined : await this.cooldownFrom(login, before);
        if (since === 'unreadable' || (since !== undefined && since >= today)) continue;
        try {
          // The member names the login AND the day: Asks re-raises a notice that is not open only when a member JOINED, so a new Pacific
          // day is a new member and the same day (or the same words while it is open) is nothing.
          await this.ports.notices.raiseOrUpdate(hooksTrustRef(login), hooksTrustAsk(login), [
            `${login}${SEPARATOR}${today}`,
          ]);
          raised.set(login, today);
          await this.ports.listed.write(
            HOOKS_ASKED_REF,
            [...raised].map(([each, day]) => `${each}${SEPARATOR}${day}`),
          );
          this.ports.journal('warden.hooks_trust_asked', { login });
        } catch {
          if (before === undefined) raised.delete(login);
          else raised.set(login, before);
          this.ports.journal('warden.hooks_trust_ask_failed', { login });
        }
      }
      return screens
        .filter(screen => screen.autonomous && screen.login !== undefined && raised.has(screen.login))
        .map(screen => screen.ferret);
    });
  }
}
