import type { AppComponent, PanelProps, PluginClient, RendererProps, SettingsProps } from '@ferretry/kernel/manifest';
import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { McpSignInRequestSource } from './features/sign-in-request/sign-in-request-kind.tsx';
import { lazyComponent } from './lazy.ts';

type Surfaces = {
  readonly panels: Record<string, AppComponent<PanelProps>>;
  readonly settings: Record<string, AppComponent<SettingsProps>>;
  readonly renderers: Record<string, AppComponent<RendererProps>>;
};

/**
 * The view module (React), loaded on first use. The specifier is a Vite dynamic-import variable (`./views/*.tsx`), which
 * is also why the type-checker, which has no React in this workspace yet, does not follow it into the views.
 */
const loadSurfaces = (): Promise<Record<string, unknown>> => import(`./views/${'surfaces'}.tsx`);

/**
 * MCP's app half: the `mcp-servers` panel on a ferret's side (Info › Folder › MCP and the Tools row) and the Settings
 * › MCP servers tab. Every surface reads and acts through the one generated client; signing in to a remote server is
 * the daemon's OAuth client at work and the app never holds a token (docs/mcp-oauth.md).
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      let surfaces: Promise<Surfaces> | undefined;
      const surfacesOf = (): Promise<Surfaces> => {
        surfaces ??= loadSurfaces().then(module =>
          (module.createSurfaces as (client: PluginClient) => Surfaces)(client),
        );
        return surfaces;
      };
      return {
        renderers: {
          'ask:overnight-sign-ins': lazyComponent<RendererProps>(
            async () => (await surfacesOf()).renderers['ask:overnight-sign-ins'] as AppComponent<RendererProps>,
          ),
        },
        panels: {
          'mcp-servers': lazyComponent<PanelProps>(
            async () => (await surfacesOf()).panels['mcp-servers'] as AppComponent<PanelProps>,
          ),
          'add-mcp-row': lazyComponent<PanelProps>(
            async () => (await surfacesOf()).panels['add-mcp-row'] as AppComponent<PanelProps>,
          ),
          'component-status': lazyComponent<PanelProps>(
            async () => (await surfacesOf()).panels['component-status'] as AppComponent<PanelProps>,
          ),
        },
        settings: {
          mcp: lazyComponent<SettingsProps>(
            async () => (await surfacesOf()).settings.mcp as AppComponent<SettingsProps>,
          ),
          'sign-ins': lazyComponent<SettingsProps>(
            async () => (await surfacesOf()).settings['sign-ins'] as AppComponent<SettingsProps>,
          ),
        },
      };
    },
  }),
  // The Requests window Asks owns draws this machine's "Sign in again" cards (a view that draws nothing).
  { background: { 'sign-in-requests': McpSignInRequestSource } },
);
