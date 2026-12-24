/**
 * Codex runs no hook until a person trusts it in Codex's own screen ("Hooks need review"; design: screens › Case 14). Ferretry's
 * own four come approved with the launch (docs/harness-dialogs.md), so a screen that stands is about SOMEBODY ELSE'S hooks: the
 * owner's own, or a repository's. Warden never answers that screen with a yes and never writes a trust mark. What it does, from the STATE of the fleet
 * on each look (never from a hook report):
 *
 * - ONE notice per Codex login and Pacific day is raised when a ferret on that login shows the screen and the login has no notice
 *   standing. It never closes by itself: it stays until the owner dismisses it, and a dismissed one is raised again only when the
 *   screen is seen again on a Pacific day LATER than the day it was dismissed. ASKS decides that, not this module: a notice is raised
 *   under a key naming its day (`raiseOnce`), so no read and no dismissal can reopen a day's notice; what this module reads (`standing`)
 *   only decides whether to try. A dismissal whose time cannot be read counts as dismissed today (fail closed), and a notice that cannot
 *   be read at all is neither raised nor declined that look;
 * - a ferret that works alone is left on the screen until its login's notice has been durably raised, then the screen is declined
 *   (hooks stay off, nothing is trusted); a failed raise declines nothing and the next look tries again;
 * - a ferret whose login is unknown asks nothing and is declined nowhere.
 *
 * Every look goes through ONE serial queue. The feature is checked armed by ONE helper (`act`), synchronously, as the very last thing
 * before the notice write (no await between the check and the write); a write already started is finished and nothing new starts after.
 */
import type { DialogInventory } from './dialog-watch.ts';
import { SerialQueue } from './serial-queue.ts';
import { pacificDayOf } from './time.ts';
import type { MachineEpisodePort, MachineRaise } from './machine-notices.ts';

/** The kind Codex's review screen is read as (`dialog.kind`); no harness is named here, only the screen. */
export const HOOKS_REVIEW_KIND = 'hooks-review';

const REF_PREFIX = 'warden:hooks-trust:';

/** The ask's raise key: one per login. A login name outside the key alphabet is spelled with `_`. */
export const hooksTrustRef = (login: string): string => `${REF_PREFIX}${login.replaceAll(/[^A-Za-z0-9_.-]/gu, '_')}`;

/** What the owner is told: what is asked, why it matters, and the exact way to answer it in Codex itself. */
export function hooksTrustAsk(login: string): MachineRaise {
  return {
    title: "Codex found commands that are not Ferretry's",
    subject: "Codex found commands that are not Ferretry's",
    why: 'They stay off until you say yes. Ferrets that work alone go on without them; one you drive waits for your answer.',
    context: [
      `Login: \`${login}\``,
      'Codex calls them hooks: commands it runs by itself.',
      'These come from your own Codex settings, a Codex plugin or a repository.',
      "Ferretry's own hooks are not in this question: a ferret that carries them has them approved.",
      'Ferretry never answers that screen with a yes for you.',
      'Your yes counts for that one Codex session only. Ferretry does not yet know whether it carries to the other ferrets on this login.',
      'Look at the hooks Codex shows before you trust them.',
      'This stays until you dismiss it. If you dismiss it and a Codex ferret on this login shows that screen on a later day, it comes back.',
    ].join('\n'),
    howToResolve:
      'Start a Codex ferret on this login that you drive yourself. At its start Codex shows "Hooks need review": press 1, "Review hooks", and read each one. Trust only a hook you know; "Trust all and continue" lets every hook on the list run. If you do not know them, change nothing: they stay off. In a Codex that is already running, type `/hooks` to review them there.',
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
  notices: MachineEpisodePort;
  journal(type: string, data: Readonly<Record<string, string>>): void;
  /** Whether the feature is still armed: asked by `act`, synchronously, right before every notice write. */
  armed(): boolean;
  nowMs(): number;
}

export class HooksTrust {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: HooksTrustPorts) {}

  /**
   * THE ONE PLACE a notice is written. The armed check is its first statement and the write starts in the same turn: nothing awaits
   * between them, so a disarm that lands during any earlier read stops the write. Answers whether the write was made and succeeded.
   */
  private act(login: string, write: () => Promise<unknown>): Promise<boolean> {
    if (!this.ports.armed()) return Promise.resolve(false);
    return write().then(
      () => true,
      () => {
        this.ports.journal('warden.hooks_trust_ask_failed', { login });
        return false;
      },
    );
  }

  /**
   * One look at the screens standing now (none when Warden is off). Raises the notice of each login whose screen stands, which has none
   * standing and none dismissed today, and answers the autonomous ferrets whose screen may now be declined: their login's notice stands
   * or stood. A login whose notice cannot be read is neither raised nor declined this look.
   */
  look(screens: readonly HooksScreen[]): Promise<readonly string[]> {
    return this.queue.run(async () => {
      const today = pacificDayOf(this.ports.nowMs());
      const shown = new Set(
        screens.flatMap(screen => (screen.login === undefined || screen.login === '' ? [] : [screen.login])),
      );
      const asked = new Set<string>();
      for (const login of shown) {
        const ref = hooksTrustRef(login);
        let standing: Awaited<ReturnType<HooksTrustPorts['notices']['standing']>>;
        try {
          standing = await this.ports.notices.standing(ref);
        } catch {
          this.ports.journal('warden.hooks_trust_standing_unreadable', { login });
          continue;
        }
        if (standing.raised) asked.add(login);
        // Standing, or closed TODAY (or closed at a time nobody can read: that counts as just now): nothing to raise.
        if (standing.open) continue;
        if (standing.raised && (standing.closedAtMs === undefined || pacificDayOf(standing.closedAtMs) >= today))
          continue;
        if (!(await this.act(login, () => this.ports.notices.raiseOnce(ref, hooksTrustAsk(login), today)))) continue;
        asked.add(login);
        this.ports.journal('warden.hooks_trust_asked', { login });
      }
      return screens
        .filter(screen => screen.autonomous && screen.login !== undefined && asked.has(screen.login))
        .map(screen => screen.ferret);
    });
  }
}
