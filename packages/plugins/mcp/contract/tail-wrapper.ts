/**
 * THE TAIL-HOST MCP WRAPPER (FT-22): what the daemon and the Tail host say to each other so a signed-in server's wrapper
 * runs on the machine of the ferrets that call it, never in the daemon's loop. The wrapper's own control messages
 * (`McpWrapperCommand`, `McpWrapperEvent`) are unchanged (`wrapper.ts`); this file only carries them over the process bus.
 *
 * The daemon is the bus's HOST end and asks; the Tail host is the PROCESS end and answers.
 *
 *   - `mcp.wrapper.start`: begin one wrapper under a name the daemon chose. A repeat of a live name is harmless.
 *   - `mcp.wrapper.send`: one control command to a started wrapper, in order (`configure` first, then grants and tokens).
 *   - `mcp.wrapper.reset`: end EVERY wrapper this host runs and answer once they are gone. A daemon that restarted sends it before its
 *     first start, so no wrapper of the daemon it replaced still holds a port or a token. The one call that names none.
 *   - `mcp.wrapper.kill`: end it. The one answer is `null`; the end itself is the `mcp.wrapper.exit` event.
 *   - event `mcp.wrapper.event`: what the wrapper said (`ready`, `renew`).
 *   - event `mcp.wrapper.exit`: the wrapper is gone, with its exit code. A host that goes away says nothing: the daemon
 *     reads the link's state (`TailWrapperLink.onState`) and treats every wrapper it started there as exited.
 *
 * A `token` command carries the server's OAuth token: the one named, sealed exception to "no secret crosses the bus"
 * (build plan §8 Q2), sent only to a host that holds `mcp.tokens`. Nothing here is logged, and the daemon never sends one
 * to a wrapper that is not its own.
 *
 * Payloads are plain JSON types (type aliases, not interfaces) so the bus's `Unsendable` check can read them, and every
 * body the host receives is parsed by the schema beside its type.
 */
import type { Cancel } from '@ferretry/kernel/contract';
import type { BusApi, BusPeer, ProcessState } from '@ferretry/kernel/contract/bus';
import { z } from 'zod';
import { McpWrapperCommandSchema, McpWrapperEventSchema, type McpWrapperEvent } from './wrapper.ts';

/** The lane the host serves wrapper calls in (`HOSTED_KINDS`: `tails.lanes.mcp`). */
export const MCP_TAIL_LANE = 'mcp';

/** The most wrappers one host runs at once: one per signed-in server, so this is generous. */
export const MCP_TAIL_MAX_WRAPPERS = 64;

/**
 * The most commands one wrapper may have waiting, by count and by bytes, on the daemon's side AND the host's: the daemon sends one
 * grant per ferret in a loop at every restart, and a wrapper that gets no CPU for a moment must not turn that burst into a refusal
 * (a refusal stops the wrapper, and its restart sends the burst again). One constant, so the two sides can never disagree.
 */
export const MCP_TAIL_QUEUE_MAX = 2_048;
export const MCP_TAIL_QUEUE_BYTES = 1024 * 1024;

/** The name the daemon gives one running wrapper: the server's access name plus a start counter, so a restart never reuses it. */
export const McpTailWrapperIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,96}$/u);
export type McpTailWrapperId = z.infer<typeof McpTailWrapperIdSchema>;

export const McpTailStartSchema = z.strictObject({ wrapper: McpTailWrapperIdSchema });
export const McpTailSendSchema = z.strictObject({ wrapper: McpTailWrapperIdSchema, command: McpWrapperCommandSchema });
export const McpTailKillSchema = z.strictObject({ wrapper: McpTailWrapperIdSchema });
export const McpTailResetSchema = z.strictObject({});
export const McpTailEventSchema = z.strictObject({ wrapper: McpTailWrapperIdSchema, event: McpWrapperEventSchema });
export const McpTailExitSchema = z.strictObject({
  wrapper: McpTailWrapperIdSchema,
  /** The wrapper's exit code; `null` when a signal ended it. */
  code: z.number().int().nullable(),
});

export type McpTailEventBody = { readonly wrapper: string; readonly event: McpWrapperEvent };
export type McpTailExitBody = { readonly wrapper: string; readonly code: number | null };

export interface McpTailApi extends BusApi {
  readonly methods: {
    readonly 'mcp.wrapper.start': {
      readonly request: z.infer<typeof McpTailStartSchema>;
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'mcp.wrapper.send': {
      readonly request: z.infer<typeof McpTailSendSchema>;
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'mcp.wrapper.reset': {
      readonly request: z.infer<typeof McpTailResetSchema>;
      readonly response: null;
      readonly effect: 'none';
    };
    readonly 'mcp.wrapper.kill': {
      readonly request: z.infer<typeof McpTailKillSchema>;
      readonly response: null;
      readonly effect: 'none';
    };
  };
  readonly events: {
    readonly 'mcp.wrapper.event': McpTailEventBody;
    readonly 'mcp.wrapper.exit': McpTailExitBody;
  };
  readonly streams: Record<never, never>;
}

/**
 * HOW THE DAEMON HALF REACHES A TAIL HOST: the one seam `LinkWrapperLauncher` (and the Warden's MCP gateway) is built on.
 * It answers for ONE machine's host. `peer` is `undefined` when this machine has no Tail host (then a start is refused in
 * words and the wrapper parks); a peer that is not up answers every call with the bus's closed or parked refusal as a
 * value, never a throw, so a caller keeps one peer and watches `onState`.
 */
export interface TailWrapperLink {
  peer(): BusPeer<McpTailApi> | undefined;
  /** Told the host's state now and at every change after, until cancelled. */
  onState(listener: (state: ProcessState) => void): Cancel;
}
