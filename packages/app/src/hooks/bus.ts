import type { DisplaySpan } from '@ferretry/kernel/manifest';
import { parseSpans } from './decls.ts';

/**
 * THE ONE PLACE A HOOK IS ASKED OF A PLUGIN. A plugin only supplies data, and one that is slow or broken never holds up a
 * menu, a message or a terminal: every ask has a time limit, an answer that is late, malformed or missing is dropped (the
 * original is drawn), and a plugin that fails {@link BREAKER_FAILS} asks in a row is not asked again for
 * {@link BREAKER_PAUSE_MS}. The bus holds no plugin code; a host is whatever can post a request to ONE frame of ONE plugin
 * of ONE daemon and report its answer, so a request can never reach another daemon's plugin.
 */

/** What a hook host (a plugin's live frame) lets the app say to it. */
export interface HookHost {
  /** Sends one request to the plugin's frame; it answers later through the {@link HookAttachment} that was made for it. */
  readonly post: (request: HookRequest) => void;
}

export type HookRequest =
  | { readonly id: number; readonly hook: 'post-process'; readonly decl: string; readonly text: string }
  | { readonly id: number; readonly hook: 'menu-select'; readonly decl: string; readonly subject?: string };

export const HOOK_LIMIT_MS = 250;
export const BREAKER_FAILS = 3;
export const BREAKER_PAUSE_MS = 30_000;
const MAX_PENDING = 64;

/**
 * One mounted frame's hold on the bus. A request belongs to the attachment it was sent through: only that attachment can
 * answer it, so a frame (another plugin's, another daemon's, or an older instance of the same one) can never settle a
 * request it was not sent. `detach` is also the revocation: every request still waiting on it is dropped at once.
 */
export interface HookAttachment {
  readonly answer: (id: number, result: unknown) => void;
  readonly detach: () => void;
}

interface Pending {
  readonly key: string;
  readonly by: HookAttachment;
  readonly settle: (result: unknown) => void;
}

export class HookBus {
  readonly #hosts = new Map<string, { readonly host: HookHost; readonly by: HookAttachment }>();
  readonly #pending = new Map<number, Pending>();
  readonly #fails = new Map<string, { count: number; until: number }>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #next = 0;

  /** What screens read to redraw when a plugin's frame comes or goes (a menu lists only what can answer). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly version = (): number => this.#version;

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A plugin's frame is live. The attachment it returns is the only thing that can answer what is asked of THIS frame and
   * the only way to say it is gone: every ask still waiting on it is dropped at once, and a replaced frame's old
   * attachment can answer nothing at all.
   */
  attach(daemon: string, plugin: string, host: HookHost): HookAttachment {
    const key = keyOf(daemon, plugin);
    const by: HookAttachment = {
      answer: (id, result) => {
        const pending = this.#pending.get(id);
        if (pending === undefined || pending.by !== by) return;
        this.#pending.delete(id);
        pending.settle(result);
      },
      detach: () => {
        for (const [id, pending] of [...this.#pending])
          if (pending.by === by) {
            this.#pending.delete(id);
            pending.settle(undefined);
          }
        if (this.#hosts.get(key)?.by !== by) return;
        this.#hosts.delete(key);
        this.#changed();
      },
    };
    // A frame that replaces another one of the same plugin drops what was waiting on the old one.
    this.#hosts.get(key)?.by.detach();
    this.#hosts.set(key, { host, by });
    this.#changed();
    return by;
  }

  /** Whether the plugin would be asked now (a frame is live and it is not resting after repeated failures). */
  available(daemon: string, plugin: string): boolean {
    const key = keyOf(daemon, plugin);
    return this.#hosts.has(key) && (this.#fails.get(key)?.until ?? 0) <= this.now();
  }

  /** The display spans one post-processor makes of `text`, or `undefined` to draw the original. */
  async postProcess(
    daemon: string,
    plugin: string,
    decl: string,
    text: string,
    limitMs: number = HOOK_LIMIT_MS,
  ): Promise<readonly DisplaySpan[] | undefined> {
    if (!this.available(daemon, plugin)) return undefined;
    const answer = await this.#ask(daemon, plugin, id => ({ id, hook: 'post-process', decl, text }), limitMs);
    const spans = answer === undefined ? undefined : parseSpans(answer);
    // A late, missing or malformed answer all count against the plugin the same way.
    this.#note(keyOf(daemon, plugin), spans !== undefined);
    return spans;
  }

  /** A person chose a plugin's menu entry. Fire-and-forget: the plugin acts on its own side; nothing is waited for. */
  select(daemon: string, plugin: string, decl: string, subject?: string): void {
    if (!this.available(daemon, plugin)) return;
    try {
      this.#hosts.get(keyOf(daemon, plugin))?.host.post({
        id: this.#next++,
        hook: 'menu-select',
        decl,
        ...(subject === undefined ? {} : { subject }),
      });
    } catch {
      /* A frame that is gone cannot be told; the entry simply did nothing. */
    }
  }

  async #ask(daemon: string, plugin: string, request: (id: number) => HookRequest, limitMs: number): Promise<unknown> {
    const key = keyOf(daemon, plugin);
    const held = this.#hosts.get(key);
    if (held === undefined || !this.available(daemon, plugin) || this.#pending.size >= MAX_PENDING) return undefined;
    const id = this.#next++;
    const answer = await new Promise<unknown>(resolve => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (result: unknown): void => {
        clearTimeout(timer);
        this.#pending.delete(id);
        resolve(result);
      };
      this.#pending.set(id, { key, by: held.by, settle });
      timer = setTimeout(() => settle(undefined), limitMs);
      try {
        held.host.post(request(id));
      } catch {
        settle(undefined);
      }
    });
    return answer;
  }

  #note(key: string, ok: boolean): void {
    if (ok) {
      this.#fails.delete(key);
      return;
    }
    const count = (this.#fails.get(key)?.count ?? 0) + 1;
    this.#fails.set(
      key,
      count >= BREAKER_FAILS ? { count: 0, until: this.now() + BREAKER_PAUSE_MS } : { count, until: 0 },
    );
  }
}

const keyOf = (daemon: string, plugin: string): string => `${daemon}\u0000${plugin}`;
