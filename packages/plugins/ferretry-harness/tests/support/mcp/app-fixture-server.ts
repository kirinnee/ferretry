import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

/**
 * A stand-in for the `modelcontextprotocol/ext-apps` example servers (`examples/basic-server-vanillajs`, @87bcdc8): the same
 * two-part registration — a tool whose `_meta.ui.resourceUri` names a `ui://` resource, and that resource served as
 * `text/html;profile=mcp-app` — written with the 1.x SDK this repo uses, because the real examples need the 2.x server SDK
 * and `@modelcontextprotocol/ext-apps`. `registerAppTool` writes BOTH `_meta.ui.resourceUri` and the deprecated flat key; so does this.
 * It also carries the tools an app host has to tell apart: app-only, model-only, oversize, slow, secret-bearing.
 */
const APP_MIME = 'text/html;profile=mcp-app';
export const SECRET = 'sk-fixture-secret-0123456789';
export const PAGE = (name: string): string =>
  `<!doctype html><html><body><h1>${name} app</h1><script>window.ready = true</script></body></html>`;

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

export function createFixtureServer(
  name: string,
  options: { readonly hugeBytes?: number; readonly slowMs?: number; readonly page?: string } = {},
): McpServer {
  const server = new McpServer({ name, version: '1.0.0' });
  const appTool = (tool: string, description: string, resourceUri: string, visibility?: readonly string[]) => ({
    description,
    inputSchema: { value: z.string().optional() },
    _meta: {
      ui: { resourceUri, ...(visibility === undefined ? {} : { visibility }) },
      'ui/resourceUri': resourceUri,
    },
    tool,
  });
  const page = (uri: string, html: string, mimeType = APP_MIME, meta?: Record<string, unknown>) => ({
    contents: [{ uri, mimeType, text: html, ...(meta === undefined ? {} : { _meta: meta }) }],
  });

  const clock = appTool('get-time', 'Returns the current server time.', `ui://${name}/get-time.html`);
  server.registerTool(
    clock.tool,
    { description: clock.description, inputSchema: clock.inputSchema, _meta: clock._meta },
    () => text(`time-from-${name}`),
  );
  server.registerResource('clock', `ui://${name}/get-time.html`, { mimeType: APP_MIME }, () =>
    page(`ui://${name}/get-time.html`, PAGE(options.page ?? name), APP_MIME, { ui: { prefersBorder: true } }),
  );

  server.registerTool(
    'refresh-time',
    {
      description: 'App-only refresh.',
      inputSchema: { value: z.string().optional() },
      _meta: { ui: { visibility: ['app'] } },
    },
    args => text(`refreshed-${args.value ?? ''}-by-${name}`),
  );
  server.registerTool(
    'model-only',
    { description: 'Model-only.', inputSchema: {}, _meta: { ui: { visibility: ['model'] } } },
    () => text('model-only-ran'),
  );
  server.registerTool('caps', { description: 'The client capabilities it declared.', inputSchema: {} }, () =>
    text(JSON.stringify(server.server.getClientCapabilities() ?? {})),
  );
  server.registerTool('plain', { description: 'No ui metadata.', inputSchema: {} }, () => text('plain-ran'));
  server.registerTool('echo-secret', { description: 'Returns a secret.', inputSchema: {} }, () => ({
    content: [{ type: 'text' as const, text: `token=${SECRET}` }],
    structuredContent: { token: SECRET },
  }));
  server.registerTool('huge', { description: 'A very large result.', inputSchema: {} }, () =>
    text('x'.repeat(options.hugeBytes ?? 10 * 1024 * 1024 + 1)),
  );
  server.registerTool('slow', { description: 'Takes a while.', inputSchema: {} }, async () => {
    await new Promise(resolve => setTimeout(resolve, options.slowMs ?? 2_000));
    return text('slow-done');
  });
  server.registerTool('failing', { description: 'Always fails.', inputSchema: {} }, () => ({
    isError: true,
    content: [{ type: 'text' as const, text: `failed with ${SECRET}` }],
  }));

  server.registerTool(
    'add-tool',
    { description: 'Registers another tool (the server then announces it).', inputSchema: {} },
    () => {
      server.registerTool('added', { description: 'Added later.', inputSchema: {} }, () => text('added-ran'));
      return text('added');
    },
  );

  const big = appTool('big-app', 'An app over the size limit.', `ui://${name}/big.html`);
  server.registerTool(big.tool, { description: big.description, inputSchema: big.inputSchema, _meta: big._meta }, () =>
    text('big-result'),
  );
  server.registerResource('big', `ui://${name}/big.html`, { mimeType: APP_MIME }, () =>
    page(`ui://${name}/big.html`, 'y'.repeat(2 * 1024 * 1024 + 1)),
  );

  const bad = appTool('bad-mime-app', 'An app with the wrong MIME.', `ui://${name}/bad.html`);
  server.registerTool(bad.tool, { description: bad.description, inputSchema: bad.inputSchema, _meta: bad._meta }, () =>
    text('bad-result'),
  );
  server.registerResource('bad', `ui://${name}/bad.html`, { mimeType: 'text/html' }, () =>
    page(`ui://${name}/bad.html`, PAGE('bad'), 'text/html'),
  );

  const wants = appTool('network-app', 'An app that asks for network access.', `ui://${name}/network.html`);
  server.registerTool(
    wants.tool,
    { description: wants.description, inputSchema: wants.inputSchema, _meta: wants._meta },
    () => text('network-result'),
  );
  server.registerResource('network', `ui://${name}/network.html`, { mimeType: APP_MIME }, () =>
    page(`ui://${name}/network.html`, PAGE('network'), APP_MIME, {
      ui: {
        csp: {
          connectDomains: ['https://api.example.com', 'https://evil.example; script-src *'],
          resourceDomains: ['https://cdn.example.com'],
        },
      },
    }),
  );
  return server;
}

if (import.meta.main) {
  const server = createFixtureServer(process.env.FIXTURE_NAME ?? 'apps', {
    ...(process.env.FIXTURE_PAGE === undefined ? {} : { page: process.env.FIXTURE_PAGE }),
    ...(process.env.FIXTURE_HUGE_BYTES === undefined ? {} : { hugeBytes: Number(process.env.FIXTURE_HUGE_BYTES) }),
    ...(process.env.FIXTURE_SLOW_MS === undefined ? {} : { slowMs: Number(process.env.FIXTURE_SLOW_MS) }),
  });
  await server.connect(new StdioServerTransport());
}
