import { z } from 'zod';

/**
 * THE CHANNEL between the daemon and one plugin's own process: one JSON object per line, in both directions
 * (docs/code-plugins.md, "The channel"). It is a stand-in for the process bus (docs/process-bus.md), whose engine is not
 * built: everything above this file talks to {@link PluginChannel} and never to a pipe, so the bus can replace the pipe
 * without touching a caller.
 *
 * A plugin's process is the owner's own code running with the owner's rights, so nothing it sends is trusted as data: every
 * line is parsed against these schemas and anything else is dropped.
 */

/** The most one line, one body or one header block may carry either way; a bigger one ends the plugin's turn with an error. */
const MAX_LINE_BYTES = 6 * 1024 * 1024;
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

const Headers = z.record(z.string().max(100), z.string().max(4000));

/** daemon → plugin. */
export const HostMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('req'),
    id: z.number().int().positive(),
    method: z.string().max(10),
    path: z.string().max(2000),
    query: z.string().max(8000),
    headers: Headers,
    body: z.string().max(MAX_BODY_BYTES).optional(),
  }),
  /** Finish what is in flight and end; the daemon ends the process itself if it does not. */
  z.strictObject({ t: z.literal('stop') }),
]);
export type HostMessage = z.infer<typeof HostMessageSchema>;

/** plugin → daemon. */
const ChildMessageSchema = z.discriminatedUnion('t', [
  /** Trusted bootstrap only: plugin bytes are withheld until the host reads this child's actual cgroup back. */
  z.strictObject({ t: z.literal('prepared'), cgroup: z.string().min(1).max(8192) }),
  /** The module loaded and the routes are served. Nothing is switched to a new version before it. */
  z.strictObject({ t: z.literal('ready') }),
  z.strictObject({
    t: z.literal('res'),
    id: z.number().int().positive(),
    status: z.number().int().min(100).max(599),
    headers: Headers.default({}),
    body: z.string().max(MAX_BODY_BYTES).default(''),
  }),
  /** One line of the plugin's own output (`fy plugin logs`). */
  z.strictObject({ t: z.literal('log'), line: z.string().max(2000) }),
]);
export type ChildMessage = z.infer<typeof ChildMessageSchema>;

/** What the daemon hears from a channel. */
export interface ChannelListener {
  message(message: ChildMessage): void;
  /** The plugin's process ended or the pipe closed; `reason` is one sentence. Heard once. */
  closed(reason: string): void;
}

/** One plugin process, as a pair of directions. The pipe is an adapter; a bus can be another. */
export interface PluginChannel {
  send(message: HostMessage): void;
  listen(listener: ChannelListener): void;
  /** Ends the process now (kill) and the channel with it. Idempotent. */
  close(): void;
}

/** Splits a stream of text into lines, holding the unfinished one; a line longer than `limit` is dropped whole. */
export class LineSplitter {
  #held = '';
  #dropping = false;
  constructor(private readonly limit: number = MAX_LINE_BYTES) {}

  push(text: string): readonly string[] {
    const out: string[] = [];
    let rest = text;
    for (;;) {
      const at = rest.indexOf('\n');
      if (at === -1) {
        if (this.#dropping) return out;
        this.#held += rest;
        if (this.#held.length > this.limit) {
          this.#held = '';
          this.#dropping = true;
        }
        return out;
      }
      const piece = rest.slice(0, at);
      rest = rest.slice(at + 1);
      if (this.#dropping) {
        this.#dropping = false;
        this.#held = '';
        continue;
      }
      const line = this.#held + piece;
      this.#held = '';
      if (line.length <= this.limit) out.push(line);
    }
  }
}

/** Reads one line as a child message; `undefined` for anything that is not one (the plugin's own stray output). */
export function parseChildLine(line: string): ChildMessage | undefined {
  try {
    const parsed = ChildMessageSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const encodeHostMessage = (message: HostMessage): string => `${JSON.stringify(message)}\n`;
