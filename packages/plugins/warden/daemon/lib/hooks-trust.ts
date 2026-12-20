/**
 * Codex runs none of Ferretry's hooks until a person trusts them in Codex's own screen ("Hooks need review"; design: screens ›
 * Case 14). Warden never answers that screen for a person and never writes a trust mark. What it does is say, ONCE PER LOGIN,
 * what to open and what to press, and close that ask by itself when a hook report of the login arrives (the proof that Codex
 * now runs our hook). A trust Warden cannot read, or a ferret whose login is unknown, raises nothing.
 */
import type { ListedNoticesStore, MachineAgendaPort, MachineRaise } from './machine-notices.ts';

/** The kind Codex's review screen is read as (`dialog.kind`); no harness is named here, only the screen. */
export const HOOKS_REVIEW_KIND = 'hooks-review';

const REF_PREFIX = 'warden:hooks-trust:';

/** The ask's raise key: one per login. A login name outside the key alphabet is spelled with `_`. */
export const hooksTrustRef = (login: string): string => `${REF_PREFIX}${login.replaceAll(/[^A-Za-z0-9_.-]/gu, '_')}`;

/** What the owner is told: what is asked, why it matters, and the exact way to answer it in Codex itself. */
export function hooksTrustAsk(login: string): MachineRaise {
  return {
    title: `Trust Ferretry's hooks in Codex? (login ${login})`,
    subject: `Codex is waiting for you to trust Ferretry's hooks on login ${login}`,
    why: "Codex does not run Ferretry's hooks until a person trusts them in Codex's own screen. Until then the signals those hooks send (a turn ended, it is waiting for you) are lost. Warden never answers that screen for you. Your yes counts for every Codex ferret on this login.",
    howToResolve:
      'Start a Codex ferret on this login that you drive yourself. At its start Codex shows "Hooks need review": press 2, "Trust all and continue". In a Codex that is already running, type /hooks to review them there. This closes by itself once the hooks report.',
    notice: true,
  };
}

export interface HooksTrustPorts {
  /** The login a ferret runs on; `undefined` when it cannot be read (then nothing is asked). */
  loginOf(ferret: string): Promise<string | undefined>;
  notices: MachineAgendaPort;
  listed: ListedNoticesStore;
  journal(type: string, data: Readonly<Record<string, string>>): void;
}

export class HooksTrust {
  constructor(private readonly ports: HooksTrustPorts) {}

  /** A ferret's Codex showed (or Warden declined) the review screen: ONE ask for its login, however often this is said. */
  async seen(ferret: string): Promise<void> {
    const login = await this.ports.loginOf(ferret).catch(() => undefined);
    if (login === undefined || login === '') return;
    await this.ports.notices.raiseOrUpdate(hooksTrustRef(login), hooksTrustAsk(login), [login]);
    this.ports.journal('warden.hooks_trust_asked', { login });
  }

  /** A hook report arrived from this ferret: Codex runs our hooks on its login now, so the ask closes. Nothing asked = nothing done. */
  async reported(ferret: string): Promise<void> {
    const login = await this.ports.loginOf(ferret).catch(() => undefined);
    if (login === undefined || login === '') return;
    const ref = hooksTrustRef(login);
    if ((await this.ports.listed.read(ref)).size === 0) return;
    await this.ports.notices.resolve(ref, 'Codex runs the hooks on this login now.');
    this.ports.journal('warden.hooks_trust_closed', { login });
  }
}
