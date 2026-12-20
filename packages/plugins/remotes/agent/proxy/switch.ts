import { type WorkerSwitch, WorkerSwitchSchema } from '@ferretry/plugin-proxies/contract';

/**
 * THE WORKER'S PROXY SWITCH (docs/proxies.md, "Worker machines"): the daemon opens a `proxy` channel whose launch text is a
 * {@link WorkerSwitch}; this machine holds it, in memory only, for as long as that channel is open, and applies it to the browser
 * programs the daemon starts here. The sign-in it may hold is never written, logged or put in an argument or environment.
 *
 * It covers BROWSER PROFILES ONLY, on Linux and on a Mac alike: no network rule is installed and no other program is routed (the
 * network-level step is parked for the owner's root step). A browser launch that names a proxy of its own is left as it is, since the
 * identity's own choice is the more specific one; every other launch is given the machine's proxy. A proxy that does not answer
 * stops the launch (`onDown: stop`, the default), or lets it go direct (`onDown: direct`, which the owner confirmed on the daemon).
 * A switch the daemon sent as `blocked` (it wants the proxy used and could not hand it over) stops every such launch with its sentence.
 */

export type SwitchAccepted =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly sentence: string };

/** What the browser driver needs of the switch. */
export interface ProxySwitchPort {
  /** A policy belongs only to the link that delivered it. A new link starts with no policy. */
  reset?(): void;
  onRetire?(listener: (generation: number) => void): () => void;
  current?(generation: number): boolean;
  /** Holds the switch the text says until `release` is called; a newer switch replaces it, and an older release then changes nothing. */
  accept(text: string): SwitchAccepted;
  /** A browser launch text, with this machine's proxy applied, or the sentence that stops the launch. */
  prepare(
    launch: string,
    bind?: (generation: number) => void,
  ): Promise<{ readonly launch: string; readonly generation?: number } | { readonly refused: string }>;
}

export class ProxySwitch implements ProxySwitchPort {
  constructor(private readonly daemonGuard = true) {}
  #held: { switch: WorkerSwitch | undefined } | undefined;
  readonly #listeners = new Set<(generation: number) => void>();

  reset(): void {
    const generation = this.#held?.switch?.generation;
    if (this.#held !== undefined) this.#held.switch = undefined;
    this.#held = undefined;
    if (generation !== undefined) for (const listener of [...this.#listeners]) listener(generation);
  }

  onRetire(listener: (generation: number) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  current(generation: number): boolean {
    return this.#held?.switch?.generation === generation;
  }

  accept(text: string): SwitchAccepted {
    if (!this.daemonGuard)
      return { ok: false, sentence: 'Update this daemon before sharing a machine proxy sign-in with this worker.' };
    let parsed: WorkerSwitch;
    try {
      parsed = WorkerSwitchSchema.parse(JSON.parse(text));
    } catch {
      // Nothing of the text is echoed: it may hold a sign-in.
      return { ok: false, sentence: 'This machine could not read the proxy switch the daemon sent.' };
    }
    const mine: { switch: WorkerSwitch | undefined } = { switch: parsed };
    this.reset();
    this.#held = mine;
    return {
      ok: true,
      release: () => {
        if (this.#held === mine) this.reset();
      },
    };
  }

  async prepare(
    launch: string,
    bind?: (generation: number) => void,
  ): Promise<{ readonly launch: string; readonly generation?: number } | { readonly refused: string }> {
    const held = this.#held?.switch;
    let body: unknown;
    try {
      body = JSON.parse(launch);
    } catch {
      return { launch }; // not ours to judge: the browser program refuses it in its own words
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return { launch };
    if ('proxy' in body) {
      if (body.proxy !== 'direct') return { launch };
      const { proxy: _direct, ...direct } = body;
      return { launch: JSON.stringify(direct) };
    }
    if (!this.daemonGuard)
      return { refused: 'Update this daemon before starting an inherited browser on this worker.' };
    if (held === undefined)
      return {
        refused:
          'This link has not delivered its machine proxy policy. Reconnect this worker or retry the proxy settings before starting an inherited browser.',
      };
    if ('blocked' in held) return { refused: held.blocked };
    bind?.(held.generation);
    if (held.state === 'off') return { launch, generation: held.generation };
    const proxy = {
      url: held.url,
      bypass: [],
      machine: { generation: held.generation, onDown: held.onDown },
      ...(held.credentials === undefined ? {} : { credentials: held.credentials }),
    };
    return { launch: JSON.stringify({ ...body, proxy }), generation: held.generation };
  }
}
