/**
 * Codex runs none of Ferretry's hooks until a person trusts them in Codex's own screen ("Hooks need review"; design: screens ›
 * Case 14). Warden never answers that screen with a yes and never writes a trust mark. What it does, from the STATE of the fleet
 * on each look (never from a hook report):
 *
 * - the ask for a login stays open while any Codex ferret on that login still shows the screen, and closes when none does;
 * - a ferret that works alone is left on the screen until its login's ask is durably raised, then the screen is declined
 *   (hooks stay off, nothing is trusted); a failed raise declines nothing and the next look tries again;
 * - a ferret whose login is unknown asks nothing and is declined nowhere.
 *
 * Raising and closing go through ONE serial queue, so two looks can never interleave an open and a close.
 */
import type { DialogInventory } from './dialog-watch.ts';
import { SerialQueue } from './serial-queue.ts';
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from './machine-notices.ts';

/** The kind Codex's review screen is read as (`dialog.kind`); no harness is named here, only the screen. */
export const HOOKS_REVIEW_KIND = 'hooks-review';

const REF_PREFIX = 'warden:hooks-trust:';

/** Where the logins whose ask is open are kept (a set, not an agenda item). */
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
      'Start a Codex ferret on this login that you drive yourself. At its start Codex shows "Hooks need review": read the hooks it lists, then press 2, "Trust all and continue", if you trust them. In a Codex that is already running, type /hooks to review them there. This closes by itself once no Codex ferret on this login shows that screen.',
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
  notices: MachineAgendaPort;
  /** The logins whose ask is open. */
  listed: ListedNoticesStore;
  journal(type: string, data: Readonly<Record<string, string>>): void;
  /** Whether the feature is still armed: asked before every write, so nothing new is written once disarming starts. */
  armed(): boolean;
}

export class HooksTrust {
  private readonly queue = new SerialQueue();

  constructor(private readonly ports: HooksTrustPorts) {}

  /**
   * One look at the screens standing now (none when Warden is off). Opens the ask of each login that has one, closes the asks of
   * logins that have none, and answers the autonomous ferrets whose screen may now be declined: their login's ask is durable.
   */
  look(screens: readonly HooksScreen[]): Promise<readonly string[]> {
    return this.queue.run(async () => {
      const asked = new Set(await this.ports.listed.read(HOOKS_ASKED_REF));
      const standing = new Set(
        screens.flatMap(screen => (screen.login === undefined || screen.login === '' ? [] : [screen.login])),
      );
      for (const login of standing) {
        if (asked.has(login) || !this.ports.armed()) continue;
        try {
          await this.ports.notices.raiseOrUpdate(hooksTrustRef(login), hooksTrustAsk(login), [login]);
          asked.add(login);
          await this.ports.listed.write(HOOKS_ASKED_REF, [...asked]);
          this.ports.journal('warden.hooks_trust_asked', { login });
        } catch {
          asked.delete(login);
          this.ports.journal('warden.hooks_trust_ask_failed', { login });
        }
      }
      for (const login of [...asked].filter(each => !standing.has(each))) {
        if (!this.ports.armed()) break;
        try {
          await this.ports.notices.resolve(
            hooksTrustRef(login),
            'No Codex ferret on this login shows the review screen now.',
          );
          asked.delete(login);
          await this.ports.listed.write(HOOKS_ASKED_REF, [...asked]);
          this.ports.journal('warden.hooks_trust_closed', { login });
        } catch {
          this.ports.journal('warden.hooks_trust_close_failed', { login });
        }
      }
      return screens
        .filter(screen => screen.autonomous && screen.login !== undefined && asked.has(screen.login))
        .map(screen => screen.ferret);
    });
  }
}
