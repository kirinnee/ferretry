import type { ComponentType } from 'react';
import type { ShellPluginClient } from '../client/daemon-client.ts';
import type { DaemonList, PairedDaemon } from '../daemons/daemon-list.ts';

/**
 * WHEN A DAEMON WANTS A PASSKEY, THE SHELL ASKS ONCE AND SENDS AGAIN ONCE (G105, `docs/design/zero-trust.md` B1).
 *
 * A machine that wants a passkey on opening answers every request `401 unlock_required`; an act that needs a recent
 * step-up answers `403 grant_step_up_required`. Neither is a failure: the daemon allowed the act and wants its owner to
 * confirm. Every plugin's call goes through the one per-daemon client (`client/daemon-client.ts`), so the client is
 * where that pause is taken — once, for every plugin, with no change in any of them:
 *
 * 1. the refusal is shown to the {@link PasskeyHandler} (Access's app half), which says whether it is a passkey need
 *    at all — the shell reads no code and parses no body of its own;
 * 2. the handler raises its ONE prompt and answers `true` once the person has confirmed and the daemon accepted it;
 * 3. the same request is sent again exactly once. A dismissed prompt returns the refusal unchanged, and a second
 *    refusal of the same kind is the answer. The unlock comes first — while it is wanted nothing else can be read —
 *    then a step-up for the act, each at most once. If that act then names its staged subject, one stricter
 *    confirmation is allowed; the act cannot change and a repeated bound refusal is final.
 *
 * A READ NEVER OPENS THE PROMPT BY ITSELF; A PRESS DOES (G95, A555 r7). A write is a press, `explicit`, and asks at
 * once; so is a read a person is pressing for (`quiet: false`: a Retry, an Unlock press). Transient user activation alone
 * NEVER makes a read a press (a Cancel click grants seconds of it, and a poll tick in them must not undo the cancel): a
 * read sent while a person acts is at most a `background` read, which respects a cancel and, for a machine that is off
 * screen, waits. Every other read is one NOBODY CAUSED — a page opening,
 * a poll, a re-render, a background view — and never opens the prompt: its step-up refusal is its answer, its unlock
 * waits silently (`unasked`), the client answers the same read from that refusal for a while instead of sending it
 * again (`client/step-up-backoff.ts`), and the shell offers ONE press for it on the page the route names
 * (`shell/passkey-bar.tsx`), so no page is left with a refusal it cannot answer.
 *
 * NOTHING HERE HOLDS A CREDENTIAL (G100). A verified step-up is a fact the DAEMON remembers about this device and this
 * copy of the app; no challenge, assertion or proof crosses this seam, and nothing here is logged.
 *
 * Only Access may provide the handler (like its device claims, {@link PASSKEY_TAKERS}): the passkeys, the unlock and
 * the ceremony are Access's (§2.3), and a second implementation would be a second prompt.
 */

/** The one plugin whose passkey handler the shell takes. */
export const PASSKEY_TAKERS: readonly string[] = Object.freeze(['access']);

/**
 * Who started the request that needs a passkey: a person pressing something (`explicit`), a page reading in the
 * background (`background`: its prompt waits for its machine to be on screen), or a read NOBODY CAUSED (`unasked`,
 * A555 r7: no person is acting on the page) — which waits for the unlock WITHOUT ever raising its prompt, and goes once a
 * person's own press confirms it.
 */
export type PromptOrigin = 'explicit' | 'background' | 'unasked';

/** What a request's method says about who started it: a read is the page's own work, anything else a press. */
export const requestOrigin = (method: string): PromptOrigin => {
  const upper = method.toUpperCase();
  return upper === 'GET' || upper === 'HEAD' ? 'background' : 'explicit';
};

/** A daemon's refusal as the client received it: its status and its whole, unparsed body. */
export interface PasskeyRefusal {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Which passkey a refusal waits on, as the handler read it. `act` is the phrase the prompt names ("open a terminal");
 * `actId` the act the daemon named, for the handler to re-read — both absent when the daemon named none.
 */
export type PasskeyNeed =
  | { readonly kind: 'unlock' }
  | { readonly kind: 'step-up'; readonly act?: string; readonly actId?: string; readonly subject?: string };

/**
 * What a bound passkey shows, as STRUCTURE (the daemon's one plain line, its label/value rows, the red warnings and the
 * amber cautions). Nothing is split out of text, so a row can never land in the warnings.
 */
export interface PasskeyWords {
  readonly does: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly warnings: readonly string[];
  readonly cautions?: readonly string[];
}

/**
 * A step-up asked BEFORE a press (today's `useStepUpRequest`): the same one prompt, never a second. With only `act`
 * it is the machine's ordinary window; with `actId` (and, for an act bound to one staged thing — a sign-in rule, a
 * paste rule, a 2FA seed — its `subject`) the proof is stamped for that act alone. `actId` and
 * `subject` are the daemon's own names, re-read by the handler, which refuses (answers `false`) anything it cannot
 * parse rather than ask unbound.
 */
export interface PasskeyAsk {
  readonly actId?: string;
  /** The phrase the prompt names; absent, the prompt says "this change". */
  readonly act?: string;
  /** The staged id the proof is bound to. */
  readonly subject?: string;
  readonly words?: PasskeyWords;
}

/** Access's side of the seam: reads a refusal, raises the one prompt, and says which machines wait on an unlock. */
export interface PasskeyHandler {
  /** Whether this refusal is a passkey need, and which. `undefined` is any other refusal, returned as it came. */
  need(refusal: PasskeyRefusal, daemon: string): PasskeyNeed | undefined;
  /**
   * Raises the one prompt for this machine; `true` once the person confirmed and the daemon accepted it. `signal` is the
   * asking request's own: when it aborts, that request leaves the prompt (`false`), and a prompt nobody waits for any more closes.
   */
  confirm(daemon: PairedDaemon, need: PasskeyNeed, origin: PromptOrigin, signal?: AbortSignal): Promise<boolean>;
  /** A bound step-up asked before a press ({@link PasskeyAsk}); always `explicit`. */
  ask(daemon: PairedDaemon, request: PasskeyAsk): Promise<boolean>;
  /** The machine on screen, or `null` for a page that shows none: its waiting background requests may now ask. */
  focus(daemon: string | null): void;
  /** Every machine with a request waiting on an unlock — the machines a list shows as locked. Stable between changes. */
  locked(): readonly string[];
  subscribe(listener: () => void): () => void;
}

/**
 * What the composition root hands the provider (`src/main.tsx`): Access's own guarded client on a daemon (the
 * ceremony's routes are Access's), the paired daemons (to name a machine apart from its twins), this copy of the app's
 * origin (the passkey's relying party) and the browser's credential container. Never a transport, never a fetch.
 */
export interface PasskeyPorts {
  /** Access's client on this daemon, or `undefined` while the shell cannot reach it (or Access is paused there). */
  readonly client: (daemon: string) => ShellPluginClient | undefined;
  readonly daemons: Pick<DaemonList, 'snapshot' | 'subscribe'>;
  readonly origin: string;
  readonly credentials: Pick<CredentialsContainer, 'create' | 'get'>;
  /**
   * Which machines are TEST instances that ask no passkey: each machine's own say on `GET /v1/health`, `false` until that is read. A
   * per-MACHINE runtime fact, not a build flag, so one app serves the owner's preview and a real install together. `subscribe` is
   * told when any answer may have changed (the health read lands) and returns the unsubscribe.
   */
  readonly testMachines?: {
    readonly skips: (daemon: string) => boolean;
    readonly subscribe: (listener: () => void) => () => void;
  };
}

/** What the provider gives: the handler the client consults, and the prompts the shell mounts once at its root. */
export interface PasskeyProvision {
  readonly handler: PasskeyHandler;
  /** The step-up prompt and the unlock prompt, mounted where every page is drawn (`shell/passkey-mount.tsx`). */
  readonly Prompts: ComponentType;
}
