/**
 * What an MCP App's host may DO in the world, as four small ports — so the host component holds no daemon
 * connection, no fetcher and no credential of its own, and a test hands it fakes.
 *
 * `daemonMcpAppPorts` is the one adapter: the two routes of the Ferretry harness's daemon half
 * (`APP_GET_ROUTE` and `APP_CALL_ROUTE` in `@ferretry/plugin-ferretry-harness/contract`, `fleet.use` + the passkey
 * unlock) through the surface's client by ROUTE KEY — never a `fetch`, never a URL. The KEYS ARE HANDED IN by whoever
 * mounts the host (J2), because naming another plugin's route is a consumption this plugin's manifest must declare, and
 * that declaration belongs with the mount. What it sends is the
 * method and its parameters; the sha256 in the path binds the server, and no session id or app-supplied id rides
 * along.
 */
import { FY_REQUEST_ID_HEADER } from '@ferretry/app';
import { AppCallResponse, AppHtmlResponse, type McpAppCallRequest, type AppRef } from './mcp-app-wire.ts';

export interface McpAppPorts {
  /** The app's HTML. The caller re-checks the hash; the daemon already has. */
  fetchHtml(app: AppRef): Promise<string>;
  /** An approved `tools/call` or a `ui://` read. Resolves with the already-masked MCP result. */
  call(app: AppRef, request: McpAppCallRequest): Promise<unknown>;
  /** Puts text into the composer as a draft labelled `from`. Never sends. */
  draft(draft: { readonly from: string; readonly text: string }): void;
  /** Opens an address the person confirmed, with no opener and no referrer. */
  openLink(url: string): void;
}

/**
 * The slice of the surface's client the adapter reads; `PluginClient['call']` fits it.
 */
export interface McpAppRouteClient {
  call(
    key: string,
    init?: {
      readonly params?: Record<string, string>;
      readonly body?: unknown;
      readonly headers?: Readonly<Record<string, string>>;
    },
  ): Promise<unknown>;
}

/**
 * The harness's two route keys, exactly as its contract spells them.
 */
export interface McpAppRoutes {
  readonly get: string;
  readonly call: string;
}

export function daemonMcpAppPorts(
  client: McpAppRouteClient,
  routes: McpAppRoutes,
  ferretId: string,
  parent: Pick<McpAppPorts, 'draft' | 'openLink'>,
  mintRequestId: () => string = () => crypto.randomUUID(),
): McpAppPorts {
  return {
    async call(app, request) {
      // The call route runs a tool, so the daemon keeps a receipt per request id (CORE-6b) and refuses a call with none: ONE fresh id
      // per logical call, which the client's own retries of this same call reuse, so a retry never runs the tool twice.
      const raw = await client.call(routes.call, {
        body: request,
        headers: { [FY_REQUEST_ID_HEADER]: mintRequestId() },
        params: { ferretId, sha256: app.sha256 },
      });
      return AppCallResponse.parse(raw).result;
    },
    draft: parent.draft,
    async fetchHtml(app) {
      const raw = await client.call(routes.get, {
        params: { ferretId, sha256: app.sha256 },
      });
      return AppHtmlResponse.parse(raw).html;
    },
    openLink: parent.openLink,
  };
}

/**
 * `window.open` with neither an opener nor a referrer, for the product's `openLink`.
 */
export function openInNewTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
