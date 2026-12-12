/**
 * Add a login's other tools: every tool the daemon's registry has beyond the two this page signs in to itself (Claude
 * Code and Codex), read from `GET /v1/logins/presets` `tools`, so a harness plugin that arrives later is listed with no
 * edit here. The registry is the installed plugins, so nothing is filtered out.
 *
 * - A tool that signs in with a login (a GitHub Copilot token) opens the providers that tool can spend.
 * - A tool whose own CLI holds the machine's one sign-in (Google Antigravity) has no login to add: its tile draws that
 *   tool's own sign-in panel (the plugin's `sign-in` panel in the `settings` slot, found by the tool's key) and leads on to
 *   Settings › Runtimes, where its runtime is set up. It is a first-class tool, so {@link MachineSignIns} draws it beside
 *   Claude Code and Codex on the page itself; {@link OtherTools}, behind the page's fold, lists only the rest.
 * - A tool no provider is made for (OpenCode takes any key login) says so: the providers below are its logins.
 */
import { PanelSlot, daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { LOGIN_ACTION_LABEL, loginWayOf, type ProviderPresetCatalog } from '../../contract/index.ts';
import { HARNESSES } from '../lib/logins-view.ts';
import { usableHarnesses } from './provider-grid.tsx';

export type RegisteredTool = NonNullable<ProviderPresetCatalog['tools']>[number];

/** The offered providers a tool can spend. */
export const providersOfTool = (catalog: ProviderPresetCatalog, key: string): ProviderPresetCatalog['presets'] =>
  catalog.presets.filter(preset => preset.offered.available && usableHarnesses(preset).includes(key));

/** Every registered tool this page does not sign in to itself. */
const otherTools = (catalog: ProviderPresetCatalog): readonly RegisteredTool[] =>
  (catalog.tools ?? []).filter(tool => !HARNESSES.includes(tool.key));

/** The tools whose own CLI holds the machine's one sign-in: drawn on the page, not behind the fold. */
const machineTools = (catalog: ProviderPresetCatalog): readonly RegisteredTool[] =>
  otherTools(catalog).filter(tool => tool.machine === true);

/**
 * Where Runtimes opens its add-runtime form with `tool` picked and a plain profile ticked: its Runtimes tab, and the page
 * item `add:<tool>` (Runtimes reads only the item; the machine segment is the daemon, as this page does not know its name).
 */
const addRuntimeHref = (daemon: string, tool: string): string =>
  `${daemonSettingsHref(daemon, 'runtimes', 'runtimes')}#machines/${encodeURIComponent(daemon)}/runtimes/${encodeURIComponent(`add:${tool}`)}`;

const TILE =
  'kt-panel flex min-h-control w-full min-w-0 flex-col items-start gap-1 p-panel text-left hover:border-accent focus-visible:border-accent';

/** A tile that holds its own controls (a sign-in panel, a link), so it is not itself a button or a link. Its row spans the whole grid: a panel needs the width. */
const TILE_STATIC = 'kt-panel flex min-h-control w-full min-w-0 flex-col items-start gap-2 p-panel text-left';

export function OtherTools({
  catalog,
  onPick,
}: {
  readonly catalog: ProviderPresetCatalog;
  readonly onPick: (key: string) => void;
}) {
  const tools = otherTools(catalog).filter(tool => tool.machine !== true);
  if (tools.length === 0) return null;
  return (
    <div className="fy-lg-group" data-add-login-other-tools="">
      <p className="m-0 text-row font-semibold text-fg">Other tools on this machine</p>
      <ul className="fy-lg-tiles">
        {tools.map(tool => {
          const providers = providersOfTool(catalog, tool.key);
          // The one plain line of how this tool gets its login, the same words every tool row uses (login-way.ts).
          const way = loginWayOf({ machine: false, accepts: tool.accepts });
          const note =
            providers.length > 0
              ? `${way.words}: ${providers.map(preset => preset.label).join(' or ')}.`
              : `${way.words}: add one from the providers below.`;
          const content = (
            <>
              <span className="text-row font-semibold text-fg">{tool.label}</span>
              <span className="text-cell leading-base text-muted" data-other-tool-note={tool.key}>
                {note}
              </span>
              {providers.length > 0 ? (
                <span className="text-cell font-semibold text-accent" data-other-tool-action={tool.key}>
                  {LOGIN_ACTION_LABEL[way.action]}
                </span>
              ) : null}
            </>
          );
          return (
            <li key={tool.key} className="flex min-w-0" data-other-tool={tool.key}>
              {providers.length > 0 ? (
                <button
                  type="button"
                  className={TILE}
                  data-other-tool-button={tool.key}
                  onClick={() => onPick(tool.key)}
                >
                  {content}
                </button>
              ) : (
                <div className={TILE} data-other-tool-button={tool.key}>
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The tools that sign in once for the whole machine (Google Antigravity), drawn right under Claude Code and Codex: each its own
 * tile with its own sign-in panel and a link on to its runtime. Nothing is drawn when the machine has none.
 */
export function MachineSignIns({ catalog }: { readonly catalog: ProviderPresetCatalog }) {
  const router = useOptionalRouter();
  const daemon = router !== null && 'daemon' in router.route ? router.route.daemon : undefined;
  const tools = machineTools(catalog);
  if (tools.length === 0) return null;
  return (
    <ul className="fy-lg-tiles" data-add-login-machine-tools="">
      {tools.map(tool => {
        // The one plain line of how this tool gets its login, the same words every tool row uses (login-way.ts).
        const way = loginWayOf({ machine: true, accepts: tool.accepts });
        const to = daemon === undefined ? undefined : addRuntimeHref(daemon, tool.key);
        // The tool's own sign-in panel (its plugin fills the `settings` slot with a panel named `sign-in`): drawn here, so a
        // person who finished setup can still sign in. Nothing is imported from that plugin; no panel placed, nothing drawn.
        return (
          <li key={tool.key} className="col-span-full flex min-w-0" data-other-tool={tool.key}>
            <div className={TILE_STATIC} data-other-tool-button={tool.key}>
              <span className="text-row font-semibold text-fg">{tool.label}</span>
              <span className="text-cell leading-base text-muted" data-other-tool-note={tool.key}>
                {`${way.words}, once for the whole machine: there is no login to add here.`}
              </span>
              {daemon === undefined ? null : (
                <div className="w-full min-w-0" data-other-tool-sign-in={tool.key}>
                  <PanelSlot
                    daemon={daemon}
                    slot="settings"
                    include={ref => ref.plugin === tool.key && ref.id === 'sign-in'}
                  />
                </div>
              )}
              {to === undefined ? null : (
                <a
                  className="min-h-control text-cell font-semibold text-accent underline"
                  href={to}
                  data-other-tool-action={tool.key}
                  onClick={event => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    router?.navigate(to);
                  }}
                >
                  {`Set up the ${tool.label} runtime`}
                </a>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
