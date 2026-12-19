import { createHash } from 'node:crypto';
import {
  type AccountRef,
  AgentNameSchema,
  type DeviceCode,
  DeviceCodeSchema,
  type DeviceCodeState,
  deviceCodeAskWords,
} from '../../../contract/routes/index.ts';
import type { SignInResult } from '../../../contract/sign-in-tool.ts';
import { blockAfter, type DeviceCodeReading, readDeviceCode } from './table.ts';

/**
 * DEVICE CODES FOR ANY TERMINAL PROGRAM (W3-2, docs/input-requests.md "Device codes"): the `sign_in` tool, once the account
 * switch has let it go, looks at the ferret's terminal until the program prints a device code, and raises ONE request for the
 * owner, one per code, each time.
 *
 * - THE CODE REACHES NO ONE BUT THE OWNER. It lives in this service's memory and on the owner's card (a person's route). The ask's
 *   words, the ferret's answer (a request id and nothing else), the security log and every log line carry none of it.
 * - WHO AND WHAT ARE THE DAEMON'S: the ferret's name from its record, the terminal key, the program the KERNEL proved there
 *   (never argv text) and the service the address belongs to. A ferret can print any text into its own pane, so a code is
 *   KNOWN (green, one-tap) only on evidence a ferret cannot write: the program the kernel proved is the tool, the code AND its
 *   address first appeared AFTER the look at which that program took the front (so nothing printed or typed before it counts),
 *   in that one block of output, while the same program stayed in front, and no ferret input reached the terminal since
 *   (`tainted`, which the Vault stamps at every write). Everything else is AMBER: no one-tap button. A code already on the
 *   screen at the first look is amber (nothing says who printed it); so is a screen with more than one code or address.
 * - NOTHING IS CLAIMED THAT IS NOT SEEN. The request ends `finished` when the program leaves the terminal or stops printing the
 *   code; Ferretry never learns that the owner approved, and the ferret reads its own terminal for the program's result.
 * - RAM only: a restart ends every request and closes its ask ({@link DeviceCodeService.restore}).
 */

/** What one look at a terminal gives: the masked-free screen text and the program the kernel proved in front. Daemon-only. */
export interface TerminalLook {
  readonly program?: string;
  readonly screen: string;
}

export interface DeviceCodeLooks {
  /** The ferret's terminal `key` now; `undefined` when there is no such terminal or it cannot be read. */
  look(ferret: string, key: string): Promise<TerminalLook | undefined>;
  /** Whether the ferret could have written to its terminals at or after `since` (ms). Unknowable counts as yes. */
  tainted(ferret: string, since: number): boolean;
}

interface DeviceCodeAsksPort {
  raise(
    ferret: string,
    card: { readonly id: string; readonly subject: string; readonly context: string; readonly howToResolve: string },
  ): Promise<{ ok: true; id: string } | { ok: false; message: string }>;
  close(id: string, reason: 'expired' | 'withdrawn' | 'source-gone', note: string): Promise<void>;
  /** The open requests' asks, so a restart can close them. */
  open(): Promise<readonly { readonly id: string }[]>;
}

export interface DeviceCodeDeps {
  readonly looks: DeviceCodeLooks;
  readonly asks: DeviceCodeAsksPort;
  readonly now: () => number;
  readonly pause: (milliseconds: number) => Promise<void>;
  readonly ids: () => string;
  /** The ferret's name, for the owner's words. Total. */
  readonly nameOf: (ferret: string) => Promise<string | undefined>;
}

/** How long a call waits for the program to print a code, and how often every look is taken. */
const FIND_MS = 15_000;
const LOOK_EVERY_MS = 1_000;
/** A device code lives about 15 minutes at most (RFC 8628's usual); a request ends at ten. */
const REQUEST_MS = 600_000;
const MAX_WAITING_PER_FERRET = 2;
const MAX_PER_HOUR = 10;
const HOUR_MS = 3_600_000;
const KEPT_MS = 600_000;

const WAITING_WORDS = (request: string): SignInResult => ({ status: 'waiting', request });
const stopped = (login: string, why: string): SignInResult => ({ status: 'stopped', login, step: 'run', why });

interface Held {
  request: DeviceCode;
  readonly askId: string;
  readonly digest: string;
  readonly tool: string;
  settledAt?: number;
}

const digestOf = (ferret: string, terminal: string, code: string): string =>
  createHash('sha256').update(`${ferret}\0${terminal}\0${code}`).digest('hex').slice(0, 24);

export class DeviceCodeService {
  readonly #held = new Map<string, Held>();
  readonly #raises = new Map<string, number[]>();
  readonly #followers = new Set<Promise<void>>();

  constructor(private readonly deps: DeviceCodeDeps) {}

  /**
   * Looks at the ferret's terminal `terminal` for a device code printed by `tool`, and raises one request for it. Total: every
   * failure is a stopped answer in a fixed sentence. The answer holds a request id and never the code.
   */
  async watch(
    ferret: string,
    call: { readonly tool: string; readonly terminal: string; readonly account: AccountRef },
  ): Promise<SignInResult> {
    const login = call.tool;
    const deadline = this.deps.now() + FIND_MS;
    // The pane as it was when the proved program first took the front, and when. Nothing in it is ever called known.
    let front: { readonly screen: string; readonly at: number } | undefined;
    for (;;) {
      // Stamped BEFORE the look: a write that lands while the pane is read must count as after it.
      const asked = this.deps.now();
      const look = await this.deps.looks.look(ferret, call.terminal).catch(() => undefined);
      if (look === undefined)
        return stopped(
          login,
          `There is no terminal named ${call.terminal} that can be read. Open it and run ${call.tool} there first.`,
        );
      // The proved program must be the tool the ferret named: anything else is amber, not a stop (the owner decides).
      const proved = look.program === call.tool;
      // Leaving the front ends the claim: a program that comes back is looked at afresh.
      if (!proved) front = undefined;
      const took = proved && front === undefined;
      if (took) front = { screen: look.screen, at: asked };
      // At the look where the program took the front (or with no program in front) whatever is on the screen was there before
      // anyone can vouch for it: it is read, and it is amber. Later, only what came after that look is read.
      const block = front === undefined || took ? undefined : blockAfter(front.screen, look.screen);
      const attributed = front !== undefined && block?.aligned === true && !this.deps.looks.tainted(ferret, front.at);
      const reading = readDeviceCode(block?.text ?? look.screen, proved ? look.program : undefined, attributed);
      if (reading !== undefined) return await this.#raise(ferret, call, look, reading);
      if (this.deps.now() >= deadline)
        return stopped(
          login,
          `No device code appeared in ${call.terminal} within ${String(FIND_MS / 1_000)} seconds. Start ${call.tool}'s sign-in there (for example with its device-code option), then call sign_in again.`,
        );
      await this.deps.pause(LOOK_EVERY_MS);
    }
  }

  async #raise(
    ferret: string,
    call: { readonly tool: string; readonly terminal: string; readonly account: AccountRef },
    look: { readonly program?: string },
    reading: DeviceCodeReading,
  ): Promise<SignInResult> {
    const now = this.deps.now();
    this.#prune(now);
    const digest = digestOf(ferret, call.terminal, reading.code);
    const same = [...this.#held.values()].find(held => held.digest === digest);
    if (same !== undefined) {
      if (same.request.state === 'waiting') return WAITING_WORDS(same.askId);
      if (same.request.state === 'dismissed')
        return stopped(call.tool, 'The owner said this sign-in was not theirs. Do not retry it; ask them what to do.');
    }
    const waiting = [...this.#held.values()].filter(
      held => held.request.ferret === ferret && held.request.state === 'waiting',
    );
    const recent = (this.#raises.get(ferret) ?? []).filter(at => now - at < HOUR_MS);
    if (waiting.length >= MAX_WAITING_PER_FERRET || recent.length >= MAX_PER_HOUR)
      return stopped(call.tool, 'Too many device-code requests are waiting for the owner. Wait for them to answer.');
    this.#raises.set(ferret, [...recent, now]);
    const name = AgentNameSchema.safeParse(await this.deps.nameOf(ferret).catch(() => undefined));
    const request = DeviceCodeSchema.parse({
      id: `dc_${this.deps.ids()}`,
      ferret,
      agentName: name.success ? name.data : 'ferret',
      terminal: call.terminal,
      ...(look.program === undefined ? {} : { program: look.program }),
      service: reading.service,
      account: call.account,
      code: reading.code,
      host: reading.host,
      path: reading.path,
      ...(reading.amber === undefined ? {} : { amber: reading.amber }),
      raisedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + REQUEST_MS).toISOString(),
      state: 'waiting',
    });
    const raised = await this.deps.asks.raise(ferret, {
      id: request.id,
      ...deviceCodeAskWords(request, reading.label),
    });
    if (!raised.ok) return stopped(call.tool, 'The owner could not be asked right now; try again later.');
    this.#held.set(request.id, { request, askId: raised.id, digest, tool: call.tool });
    const follower = this.#follow(request.id)
      .catch(() => undefined)
      .finally(() => this.#followers.delete(follower));
    this.#followers.add(follower);
    return WAITING_WORDS(raised.id);
  }

  /** Watches one request until the program leaves, the code is gone, the owner dismisses it or the time is up. */
  async #follow(id: string): Promise<void> {
    for (;;) {
      const held = this.#held.get(id);
      if (held === undefined || held.request.state !== 'waiting') return;
      if (this.deps.now() >= Date.parse(held.request.expiresAt)) return await this.#settle(id, 'expired');
      await this.deps.pause(LOOK_EVERY_MS * 2);
      const current = this.#held.get(id);
      if (current === undefined || current.request.state !== 'waiting') return;
      const look = await this.deps.looks.look(current.request.ferret, current.request.terminal).catch(() => undefined);
      const stillThere =
        look !== undefined && look.program === current.request.program && look.screen.includes(current.request.code);
      if (!stillThere) return await this.#settle(id, 'finished');
    }
  }

  async #settle(id: string, state: Exclude<DeviceCodeState, 'waiting'>): Promise<void> {
    const held = this.#held.get(id);
    if (held === undefined || held.request.state !== 'waiting') return;
    held.request = { ...held.request, state };
    held.settledAt = this.deps.now();
    await this.deps.asks.close(
      held.askId,
      state === 'expired' ? 'expired' : 'withdrawn',
      state === 'finished'
        ? 'The program left the terminal.'
        : state === 'expired'
          ? 'The code ran out of time.'
          : 'The owner said it was not them.',
    );
  }

  #prune(now: number): void {
    for (const [id, held] of this.#held)
      if (held.settledAt !== undefined && now - held.settledAt > KEPT_MS) this.#held.delete(id);
  }

  /** The owner's view: every request that is waiting or only just ended, newest first. */
  list(): readonly DeviceCode[] {
    this.#prune(this.deps.now());
    return [...this.#held.values()].map(held => held.request).sort((a, b) => b.raisedAt.localeCompare(a.raisedAt));
  }

  get(ferret: string, id: string): DeviceCode | undefined {
    const request = this.#held.get(id)?.request;
    return request?.ferret === ferret ? request : undefined;
  }

  /** "Not me": ends the request; the ferret's next call is told to stop. Idempotent. */
  async dismiss(ferret: string, id: string): Promise<DeviceCode | undefined> {
    if (this.get(ferret, id) === undefined) return undefined;
    await this.#settle(id, 'dismissed');
    return this.get(ferret, id);
  }

  /** A ferret that ended takes its requests with it. */
  async ferretEnded(ferret: string): Promise<void> {
    for (const held of [...this.#held.values()])
      if (held.request.ferret === ferret) await this.#settle(held.request.id, 'finished');
  }

  /** No request outlives a restart: every ask still open is closed. */
  async restore(): Promise<void> {
    for (const ask of await this.deps.asks.open())
      await this.deps.asks.close(ask.id, 'source-gone', 'The request did not survive a restart.');
  }

  /** Resolves when every follower started so far has ended (a test's way to wait). */
  async idle(): Promise<void> {
    await Promise.all([...this.#followers]);
  }
}
