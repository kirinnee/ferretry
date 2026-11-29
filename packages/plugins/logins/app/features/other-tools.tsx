/**
 * Add a login's other tools: every tool the daemon's registry has beyond the two this page signs in to itself (Claude
 * Code and Codex), read from `GET /v1/logins/presets` `tools`, so a harness plugin that arrives later is listed with no
 * edit here.
 *
 * - A tool that signs in with a login (a GitHub Copilot token) opens the providers that tool can spend.
 * - A tool whose own CLI holds the machine's one sign-in (Google Antigravity) has no login to add: the tile says so and
 *   where the runtime is added instead. Nothing is written by looking at it.
 */
import type { ProviderPresetCatalog } from '../../contract/index.ts';
import { HARNESSES } from '../lib/logins-view.ts';
import { usableHarnesses } from './provider-grid.tsx';

export type RegisteredTool = NonNullable<ProviderPresetCatalog['tools']>[number];

/** The offered providers a tool can spend. */
export const providersOfTool = (catalog: ProviderPresetCatalog, key: string): ProviderPresetCatalog['presets'] =>
  catalog.presets.filter(preset => preset.offered.available && usableHarnesses(preset).includes(key));

/**
 * The registered tools this page does not sign in to itself and has something to say about: a tool whose own CLI holds the
 * machine's sign-in, or one a provider here is made for. A tool no provider names (OpenCode takes any key login) is left out.
 */
const otherTools = (catalog: ProviderPresetCatalog): readonly RegisteredTool[] =>
  (catalog.tools ?? []).filter(
    tool => !HARNESSES.includes(tool.key) && (tool.machine === true || providersOfTool(catalog, tool.key).length > 0),
  );

export function OtherTools({
  catalog,
  onPick,
}: {
  readonly catalog: ProviderPresetCatalog;
  readonly onPick: (key: string) => void;
}) {
  const tools = otherTools(catalog);
  if (tools.length === 0) return null;
  return (
    <div className="fy-lg-group" data-add-login-other-tools="">
      <p className="m-0 text-row font-semibold text-fg">Other tools on this machine</p>
      <ul className="fy-lg-tiles">
        {tools.map(tool => {
          const providers = providersOfTool(catalog, tool.key);
          const note =
            tool.machine === true
              ? `${tool.label} signs in once for the whole machine, through its own program, so there is no login to add here. Add it as a runtime in Settings › Runtimes › Advanced, then sign in with its own program.`
              : `${tool.label} signs in with ${providers.map(preset => preset.label).join(' or ')}.`;
          const opens = tool.machine !== true;
          return (
            <li key={tool.key} className="flex min-w-0" data-other-tool={tool.key}>
              <button
                type="button"
                className="kt-panel flex min-h-control w-full min-w-0 flex-col items-start gap-1 p-panel text-left hover:border-accent focus-visible:border-accent"
                aria-disabled={opens ? undefined : true}
                data-other-tool-button={tool.key}
                onClick={() => {
                  if (opens) onPick(tool.key);
                }}
              >
                <span className="text-row font-semibold text-fg">{tool.label}</span>
                <span className="text-cell leading-base text-muted" data-other-tool-note={tool.key}>
                  {note}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
