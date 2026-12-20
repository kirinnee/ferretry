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

/** Whether something answers on that address now. It never throws: no answer is `false`. */
export type ProxyProbe = (host: string, port: number) => Promise<boolean>;

export type SwitchAccepted =
  | { readonly ok: true; readonly release: () => void }
  | { readonly ok: false; readonly sentence: string };

/** What the browser driver needs of the switch. */
export interface ProxySwitchPort {
  /** A policy belongs only to the link that delivered it. A new link starts with no policy. */
  reset?(): void;
  /** Holds the switch the text says until `release` is called; a newer switch replaces it, and an older release then changes nothing. */
  accept(text: string): SwitchAccepted;
  /** A browser launch text, with this machine's proxy applied, or the sentence that stops the launch. */
  prepare(launch: string): Promise<{ readonly launch: string } | { readonly refused: string }>;
}

const DEFAULT_PORTS = { http: 80, socks5: 1080 } as const;

/** Where a proxy listens, from an address the contract already accepted. */
function endpoint(url: string): { readonly host: string; readonly port: number } {
  const parsed = new URL(url);
  const scheme = parsed.protocol === 'socks5:' ? 'socks5' : 'http';
  return {
    host: parsed.hostname.replace(/^\[(.*)\]$/u, '$1'),
    port: parsed.port === '' ? DEFAULT_PORTS[scheme] : Number(parsed.port),
  };
}

export class ProxySwitch implements ProxySwitchPort {
  #held: { readonly switch: WorkerSwitch } | undefined;

  constructor(private readonly probe: ProxyProbe) {}

  reset(): void {
    this.#held = undefined;
  }

  accept(text: string): SwitchAccepted {
    let parsed: WorkerSwitch;
    try {
      parsed = WorkerSwitchSchema.parse(JSON.parse(text));
    } catch {
      // Nothing of the text is echoed: it may hold a sign-in.
      return { ok: false, sentence: 'This machine could not read the proxy switch the daemon sent.' };
    }
    const mine = { switch: parsed };
    this.#held = mine;
    return {
      ok: true,
      release: () => {
        if (this.#held === mine) this.#held = undefined;
      },
    };
  }

  async prepare(launch: string): Promise<{ readonly launch: string } | { readonly refused: string }> {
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
    if (held === undefined)
      return {
        refused:
          'This link has not delivered its machine proxy policy. Reconnect this worker or retry the proxy settings before starting an inherited browser.',
      };
    if (held.state === 'off') return { launch };
    if ('blocked' in held) return { refused: held.blocked };
    const { host, port } = endpoint(held.url);
    if (!(await this.probe(host, port))) {
      return held.onDown === 'direct'
        ? { launch }
        : {
            refused: `The proxy "${held.name}" is not answering, so this machine's browser did not start. Bring the proxy back, or set onDown: direct in proxies.yaml.`,
          };
    }
    const proxy = {
      url: held.url,
      bypass: [],
      ...(held.credentials === undefined ? {} : { credentials: held.credentials }),
    };
    return { launch: JSON.stringify({ ...body, proxy }) };
  }
}
