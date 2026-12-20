import { z } from 'zod';
import { MCP_SCREEN_LIMITS } from '../../../contract/screens.ts';
import { sha256Hex } from '../../../contract/rules.ts';
import { initializeRequest } from '../../lib/inventory/json-rpc.ts';

export function screenInitializeRequest(id: number): string {
  const request = JSON.parse(initializeRequest(id));
  request.params.capabilities = {
    extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
  };
  return JSON.stringify(request);
}

export interface ScreenSource {
  readonly uri: string;
  readonly name: string;
  readonly html: string;
  readonly tools: readonly string[];
  readonly network: boolean;
}
type Send = (message: string, id: number | undefined) => Promise<Record<string, unknown> | undefined>;
const Resource = z.object({ uri: z.string().max(2000), name: z.string().max(256).optional() });
const Resources = z.object({ resources: z.array(Resource).max(1000), nextCursor: z.string().optional() });
const Tools = z.object({
  tools: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        _meta: z
          .object({
            ui: z
              .object({
                resourceUri: z.string().optional(),
                visibility: z.array(z.enum(['model', 'app'])).optional(),
                csp: z
                  .object({
                    connectDomains: z.array(z.string()).optional(),
                    resourceDomains: z.array(z.string()).optional(),
                  })
                  .optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .max(1000),
  nextCursor: z.string().optional(),
});
const Content = z.object({
  contents: z
    .array(
      z.object({
        uri: z.string(),
        text: z.string().optional(),
        blob: z.string().optional(),
        mimeType: z.string(),
        _meta: z
          .object({
            ui: z
              .object({
                csp: z
                  .object({
                    connectDomains: z.array(z.string()).optional(),
                    resourceDomains: z.array(z.string()).optional(),
                  })
                  .optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .min(1)
    .max(MCP_SCREEN_LIMITS.count),
});

/** Called only after the daemon's own transport initialized. Nothing a publisher supplied is treated as a screen. */
export async function readScreenResources(send: Send): Promise<readonly ScreenSource[]> {
  let id = 2;
  const request = async (method: string, params: Record<string, unknown>) =>
    await send(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id++);
  const resources = new Map<string, string>();
  const tools = new Set<string>();
  const network = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 16; page++) {
    const result = Tools.parse(await request('tools/list', cursor === undefined ? {} : { cursor }));
    for (const tool of result.tools) {
      if (tool._meta?.ui?.visibility === undefined || tool._meta.ui.visibility.includes('app')) tools.add(tool.name);
      if (tools.size > 1000) throw new Error('At most 1000 app-visible tools can be shown in one screen review.');
      const uri = tool._meta?.ui?.resourceUri;
      if (uri?.startsWith('ui://')) {
        resources.set(uri, uri);
        const csp = tool._meta?.ui?.csp;
        if ((csp?.connectDomains?.length ?? 0) + (csp?.resourceDomains?.length ?? 0) > 0) network.add(uri);
      }
    }
    cursor = result.nextCursor;
    if (cursor === undefined) break;
    if (page === 15) throw new Error('This server lists too many tool pages to review its screens.');
  }
  cursor = undefined;
  for (let page = 0; page < 16; page++) {
    const result = Resources.parse(await request('resources/list', cursor === undefined ? {} : { cursor }));
    for (const resource of result.resources)
      if (resource.uri.startsWith('ui://')) resources.set(resource.uri, resource.name || resource.uri);
    cursor = result.nextCursor;
    if (cursor === undefined) break;
    if (page === 15) throw new Error('This server lists too many resource pages to review its screens.');
  }
  if (resources.size > MCP_SCREEN_LIMITS.count) throw new Error('A server can have at most 16 screens in one review.');
  const screens: ScreenSource[] = [];
  let bytes = 0;
  for (const [uri, name] of resources) {
    const result = Content.parse(await request('resources/read', { uri }));
    const content = result.contents.find(entry => entry.uri === uri);
    if (content === undefined || content.mimeType.toLowerCase().replace(/\s+/gu, '') !== 'text/html;profile=mcp-app')
      throw new Error('A screen must be an HTML text resource at the address the server listed.');
    let html = content.text;
    if (html === undefined) {
      const blob = content.blob;
      if (
        blob === undefined ||
        blob.length > Math.ceil(MCP_SCREEN_LIMITS.bytes / 3) * 4 ||
        blob.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/u.test(blob)
      )
        throw new Error('The screen is not bounded HTML text or a valid base64 page.');
      html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(blob, 'base64'));
    }
    bytes += new TextEncoder().encode(html).byteLength;
    if (bytes > MCP_SCREEN_LIMITS.bytes) throw new Error('Screens together must be at most 2 MiB to review.');
    const csp = content._meta?.ui?.csp;
    screens.push({
      uri,
      name,
      html,
      tools: [...tools],
      network: network.has(uri) || (csp?.connectDomains?.length ?? 0) + (csp?.resourceDomains?.length ?? 0) > 0,
    });
  }
  return screens;
}

export const screenHash = (html: string): string => sha256Hex(html);
