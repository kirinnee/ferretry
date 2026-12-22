import type { BrowserToolCall } from '../../contract/wire/tool-call.ts';
import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { BROWSER_WAIT_MAX_MS, BrowserToolAnswerSchema, BrowsersEndpoints } from '../../contract/index.ts';
import { BROWSER_WAIT_TOTAL_MAX_MS } from './limits.ts';

/**
 * Every browser verb's one way to the daemon.
 *
 * TWO CALLERS, TWO ROADS. Named with `--ferret`, the verb is a PERSON acting on that ferret's pages, through the
 * declared route `POST /v1/ferrets/:ferretId/surfaces/browser/tools`. Unnamed, it is the ferret this runs inside,
 * calling its own agent tool (`browser_click`, …), which the shell's tool client dispatches.
 */

/** What the shell's tool client offers a half (`PluginClient.tool`), when it offers one. */
interface ToolCaller {
  tool(name: string, input: unknown): Promise<unknown>;
}

const callsTools = (client: PluginClient): client is PluginClient & ToolCaller =>
  typeof (client as Partial<ToolCaller>).tool === 'function';

const SurfaceLineSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
  openerId: z.string().optional(),
  available: z.boolean().optional(),
});

/** What a tool puts beside its sentence: the pages it lists, whether a wait matched, and a picture. */
const ToolDataSchema = z.looseObject({
  surfaces: z.array(SurfaceLineSchema).optional(),
  matched: z.boolean().optional(),
  picture: z.looseObject({ mime: z.string(), base64: z.string() }).optional(),
});

type SurfaceLine = z.infer<typeof SurfaceLineSchema>;

export interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
  readonly surfaces: readonly SurfaceLine[];
  readonly matched?: boolean;
  readonly picture?: { readonly mime: string; readonly base64: string };
}

class BrowserCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserCallError';
  }
}

function readAnswer(answer: unknown): ToolAnswer {
  const kernel = BrowserToolAnswerSchema.safeParse(answer);
  if (!kernel.success)
    throw new BrowserCallError('the daemon answered a browser tool in a shape this build does not read');
  const data = ToolDataSchema.safeParse(kernel.data.data);
  return {
    text: kernel.data.text,
    isError: kernel.data.isError === true,
    surfaces: data.success ? (data.data.surfaces ?? []) : [],
    ...(data.success && data.data.matched !== undefined ? { matched: data.data.matched } : {}),
    ...(data.success && data.data.picture !== undefined ? { picture: data.data.picture } : {}),
  };
}

/** `browser_wait_for` → the call a person's route takes. */
const callName = (tool: string): string => tool.replace(/^browser_/u, 'browser.');

export class BrowserClient {
  /** Every route a verb calls, as one function per row of the table the daemon serves. */
  readonly routes: EndpointsClient<typeof BrowsersEndpoints>;

  constructor(private readonly client: PluginClient) {
    this.routes = endpointsClient(BrowsersEndpoints, client);
  }

  /** One tool call. `ferret` names the ferret a person acts on; absent, the caller is the ferret itself. */
  async tool(tool: string, input: Readonly<Record<string, unknown>>, ferret?: string): Promise<ToolAnswer> {
    if (ferret !== undefined)
      return readAnswer(
        // A verb's input is the person's own words: the daemon judges it and its sentence is the one printed.
        await this.routes.tools({
          params: { ferretId: ferret },
          body: { tool: callName(tool), ...input } as BrowserToolCall,
        }),
      );
    if (!callsTools(this.client))
      throw new BrowserCallError(
        'this build cannot call a ferret’s own browser tools from the command line yet: pass --ferret <id> to act on a ferret’s pages yourself',
      );
    return readAnswer(await this.client.tool(tool, input));
  }

  /**
   * Waits up to `totalMs` for one page condition, asking the daemon in slices of at most {@link BROWSER_WAIT_MAX_MS}
   * so no single request outlives its idle timeout. A `time` wait is a plain sleep and is asked once. The answer is
   * the last slice's: `matched === false` means the budget ran out.
   */
  async wait(input: Readonly<Record<string, unknown>>, totalMs: number, ferret?: string): Promise<ToolAnswer> {
    if (input.time !== undefined) return await this.tool('browser_wait_for', input, ferret);
    let remaining = Math.min(Math.max(totalMs, 100), BROWSER_WAIT_TOTAL_MAX_MS);
    for (;;) {
      const slice = Math.min(remaining, BROWSER_WAIT_MAX_MS);
      remaining -= slice;
      const answer = await this.tool('browser_wait_for', { ...input, timeoutMs: Math.max(slice, 100) }, ferret);
      if (answer.isError || answer.matched !== false || remaining <= 0) return answer;
    }
  }
}
