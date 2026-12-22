/**
 * A per-daemon client that answers the way a daemon that NAMES ITS ANSWERS does: each read has a body and a tag, a read that
 * sends the tag it was last given is told "304", and every request is recorded as the client saw it. `version` is the test's: change
 * it and the next read is a 200 with a new tag. `refuse` makes the next read fail the way a daemon refuses.
 */
import type { PluginConditionalAnswer, PluginConditionalInit } from '@ferretry/kernel/manifest';
import { DaemonCallError, type UsageClient } from '../../../../app/shell.ts';

export interface HeldAsk {
  readonly route: string;
  readonly params: Readonly<Record<string, string>>;
  readonly init: PluginConditionalInit | undefined;
}

export interface HeldDaemon extends UsageClient {
  /** Reads that went through `conditional` (a tagged read), in order. */
  readonly asked: HeldAsk[];
  /** Reads that went through `call` (plain, whole ones), in order. */
  readonly called: { readonly route: string; readonly init: unknown }[];
  state: { version: number; tagged: boolean; refuse: DaemonCallError | undefined };
}

export function heldDaemon(
  body: (
    route: string,
    params: Readonly<Record<string, string>>,
    query: Readonly<Record<string, string>> | undefined,
  ) => unknown,
): HeldDaemon {
  const asked: HeldAsk[] = [];
  const called: { route: string; init: unknown }[] = [];
  const state: HeldDaemon['state'] = { version: 1, tagged: true, refuse: undefined };
  const client: HeldDaemon = {
    asked,
    called,
    state,
    call: (async (route: string, init: { params?: Record<string, string>; query?: Record<string, string> } = {}) => {
      called.push({ route, init });
      if (state.refuse !== undefined) throw state.refuse;
      return body(route, init.params ?? {}, init.query);
    }) as UsageClient['call'],
    async conditional(route, params, init): Promise<PluginConditionalAnswer> {
      asked.push({ route, params: { ...params }, init });
      if (state.refuse !== undefined) throw state.refuse;
      const etag = `"${route}|${JSON.stringify(init?.query ?? {})}|v${String(state.version)}"`;
      if (state.tagged && init?.ifNoneMatch === etag) return { status: 304, etag };
      const answer = body(route, params, init?.query);
      return state.tagged ? { status: 200, etag, body: answer } : { status: 200, body: answer };
    },
  };
  return client;
}
