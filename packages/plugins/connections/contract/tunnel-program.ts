/**
 * THE TUNNEL'S PROGRAM, for the one plugin that installs programs by a person's press (Onboarding, "Computer tools"). Connections owns
 * every fact about it: where it is, which release Ferretry installs, the folder it lies in, the look before each start. Onboarding owns
 * the press: who may, the passkey, the job and its line in the security log.
 *
 * THE PORT NAMES ITS ONE TAKER, so no other plugin can hold it (the kernel does not start one that asks). No method takes an address, a
 * version or a path: a caller can say "do it" and nothing else. Nothing here answers with the tunnel's token or its environment.
 */
import { definePort } from '@ferretry/kernel/contract';

/** The release Ferretry would load for this computer. */
export interface TunnelProgramRelease {
  readonly version: string;
  /** The exact address it is loaded from, to show and never to send back. */
  readonly url: string;
  /** Whole megabytes of the download. */
  readonly sizeMb: number;
}

export type TunnelProgramView = {
  /** The tunnel is switched on and is not running for want of this program: it starts at the next try or restart, never by an install. */
  readonly waiting: boolean;
} & (
  | {
      readonly state: 'here';
      readonly path: string;
      /** `named`: FY_CLOUDFLARED. `own`: the person's, on the search path. `ferretry`: the one Ferretry put there, used last. */
      readonly source: 'named' | 'own' | 'ferretry';
      /** Known for Ferretry's own only: no other program is started to ask. */
      readonly version?: string;
      /** This Ferretry carries another release than the one it installed here. */
      readonly update?: TunnelProgramRelease;
    }
  | {
      readonly state: 'missing';
      /** Absent where Ferretry has no release for this computer. */
      readonly release?: TunnelProgramRelease;
      /** One sentence, when the file Ferretry installed is no longer the one it put there. */
      readonly changed?: string;
    }
  /** FY_CLOUDFLARED names something that cannot run. It is said, and nothing else is used instead. */
  | { readonly state: 'unusable'; readonly path: string }
);

export type TunnelProgramInstalled =
  | { readonly installed: true }
  /** One plain sentence; whatever was there before is there still. */
  | { readonly installed: false; readonly sentence: string };

export interface TunnelProgramApi {
  /** Read by looking, each time: nothing is started and nothing is kept. */
  read(): Promise<TunnelProgramView>;
  /** Loads, checks and places the release. A second call while one runs is the same install. It starts no tunnel. */
  install(): Promise<TunnelProgramInstalled>;
}

export const TunnelProgramPort = definePort<TunnelProgramApi>('tunnel-program', { takers: ['onboarding'] });
