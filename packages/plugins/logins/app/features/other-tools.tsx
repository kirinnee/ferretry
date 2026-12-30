/**
 * Add a login's tools: every tool the daemon's registry has beyond the two this page signs in to itself (Claude
 * Code and Codex), in ONE list in the one tool order (contract/tool-order.ts), read from `GET /v1/logins/presets` `tools`, so a harness plugin that arrives later is listed with no
 * edit here. The registry is the installed plugins, so nothing is filtered out.
 *
 * - A tool that signs in with a login (a GitHub Copilot token) opens the providers that tool can spend.
 * - A tool whose own CLI holds the machine's one sign-in (Google Antigravity) has no login to add: its tile draws that
 *   tool's own sign-in panel (the plugin's `sign-in` panel in the `settings` slot, found by the tool's key) and leads on to
 *   Settings › Runtimes, where its runtime is set up.
 *
 * {@link ToolTiles} draws every one of them on the page itself, right under Claude Code and Codex, in tool order: none is behind a
 * fold (the fold keeps only the API keys and providers).
 * - A tool whose own plugin signs in AND that takes a key (Kiro) draws that panel first; "Use a key instead" in it opens its providers.
 * - A tool no provider is made for (OpenCode takes any key login) says so: the providers below are its logins.
 */
import { PanelSlot, daemonSettingsHref, useOptionalRouter, useSlotHasUsablePanels } from '@ferretry/app';
import { type ReactNode, useState } from 'react';
import {
  inToolOrder,
  LOGIN_ACTION_LABEL,
  loginWayOf,
  MISSING_TOOL_SLOT,
  type ProviderPresetCatalog,
} from '../../contract/index.ts';
import { HARNESSES } from '../lib/logins-view.ts';
import { usableHarnesses } from './provider-grid.tsx';

export type RegisteredTool = NonNullable<ProviderPresetCatalog['tools']>[number];

/** The offered providers a tool can spend. */
export const providersOfTool = (catalog: ProviderPresetCatalog, key: string): ProviderPresetCatalog['presets'] =>
  catalog.presets.filter(preset => preset.offered.available && usableHarnesses(preset).includes(key));

/**
 * Every registered tool in tool order. Without `signIn`, the two this page signs in to by itself (Claude Code and Codex) are left to it;
 * with it, they stand in the SAME list, none above another, and `signIn(key)` draws what a tool with its own sign-in shows.
 */
const otherTools = (catalog: ProviderPresetCatalog, own: boolean): readonly RegisteredTool[] =>
  inToolOrder(
    (catalog.tools ?? []).filter(tool => own || !HARNESSES.includes(tool.key)),
    tool => tool.key,
  );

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

/** A tool whose providers the person picks from (a login with a key): a tile that opens them. */
function ProviderToolTile({
  catalog,
  tool,
  daemon,
  onPick,
  onShowProviders,
}: {
  readonly catalog: ProviderPresetCatalog;
  readonly tool: RegisteredTool;
  readonly daemon: string | undefined;
  readonly onPick: (key: string) => void;
  readonly onShowProviders: () => void;
}) {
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
      <span className="text-cell font-semibold text-accent" data-other-tool-action={tool.key}>
        {providers.length > 0 ? LOGIN_ACTION_LABEL[way.action] : 'Show the providers'}
      </span>
    </>
  );
  return (
    <li className="flex min-w-0 flex-col gap-2" data-other-tool={tool.key}>
      {/* A tool no provider is made for points at the providers below: its tile opens them and brings them into view. */}
      <button
        type="button"
        className={TILE}
        data-other-tool-button={tool.key}
        onClick={() => (providers.length > 0 ? onPick(tool.key) : onShowProviders())}
      >
        {content}
      </button>
      {/* A tool that is not on this machine installs right here (nothing is drawn for one that is). */}
      {daemon === undefined ? null : (
        <PanelSlot
          daemon={daemon}
          slot={MISSING_TOOL_SLOT}
          props={{ harness: tool.key, label: tool.label, onInstalled: () => undefined, quiet: true }}
        />
      )}
    </li>
  );
}

/**
 * A tool whose own CLI holds the machine's one sign-in (Google Antigravity): its own sign-in panel and a link on to its runtime. With
 * `onUseKey` the tool takes a key too (Kiro): its panel offers it, and makes the runtime itself.
 */
function MachineToolTile({
  tool,
  daemon,
  router,
  onUseKey,
  ownAccounts,
}: {
  readonly onUseKey?: () => void;
  /** The way to add an own account of the tool, where it takes any. */
  readonly ownAccounts?: ((key: string, daemon: string) => ReactNode) | undefined;
  readonly tool: RegisteredTool;
  readonly daemon: string | undefined;
  readonly router: ReturnType<typeof useOptionalRouter>;
}) {
  // The one plain line of how this tool gets its login, the same words every tool row uses (login-way.ts).
  const way = loginWayOf({ machine: true, ownSignIn: tool.ownSignIn, accepts: tool.accepts });
  const to = daemon === undefined ? undefined : addRuntimeHref(daemon, tool.key);
  // A tool that is not on the machine shows the install card (Runtimes fills the slot) and nothing else; its own sign-in is drawn once it is here.
  // With no card placed there is nothing to wait for, so the sign-in stands as it always did.
  const cardPlaced = useSlotHasUsablePanels(daemon ?? '', MISSING_TOOL_SLOT);
  // What the card found: the tool is here, or missing, or the machine could not be looked at (then nothing is known, so the tool's own
  // sign-in stands as it always did and is never hidden behind a card that only says it could not look).
  const [found, setFound] = useState<'here' | 'missing' | 'unknown' | undefined>(undefined);
  const signInShown = daemon !== undefined && (!cardPlaced || found === 'here' || found === 'unknown');
  // The tool's own sign-in panel (its plugin fills the `settings` slot with a panel named `sign-in`): drawn here, so a
  // person who finished setup can still sign in. Nothing is imported from that plugin; no panel placed, nothing drawn.
  return (
    <li className="col-span-full flex min-w-0" data-other-tool={tool.key}>
      <div className={TILE_STATIC} data-other-tool-button={tool.key}>
        <span className="text-row font-semibold text-fg">{tool.label}</span>
        <span className="text-cell leading-base text-muted" data-other-tool-note={tool.key}>
          {onUseKey === undefined
            ? `${way.words}, once for the whole machine: there is no login to add here.`
            : `${way.words}.`}
        </span>
        {daemon === undefined || !cardPlaced ? null : (
          <div className="w-full min-w-0" data-other-tool-install={tool.key}>
            <PanelSlot
              daemon={daemon}
              slot={MISSING_TOOL_SLOT}
              props={{
                harness: tool.key,
                label: tool.label,
                quiet: true,
                onInstalled: () => setFound('here'),
                onChecked: (here: boolean | undefined) =>
                  setFound(here === undefined ? 'unknown' : here ? 'here' : 'missing'),
              }}
            />
          </div>
        )}
        {!signInShown ? null : (
          <div className="w-full min-w-0" data-other-tool-sign-in={tool.key}>
            <PanelSlot
              daemon={daemon}
              slot="settings"
              include={ref => ref.plugin === tool.key && ref.id === 'sign-in'}
              {...(onUseKey === undefined ? {} : { props: { onUseKey } })}
            />
          </div>
        )}
        {signInShown ? ownAccounts?.(tool.key, daemon) : null}
        {to === undefined || !signInShown || onUseKey !== undefined ? null : (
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
}

/**
 * Every tool beyond Claude Code and Codex, in the one tool order, none behind a fold: a tool that signs in once for the whole machine
 * draws its own sign-in panel, any other opens the providers it can spend. Nothing is drawn when the registry has none.
 */
export function ToolTiles({
  catalog,
  onPick,
  onShowProviders,
  signIn,
  ownAccounts,
}: {
  readonly catalog: ProviderPresetCatalog;
  readonly onPick: (key: string) => void;
  readonly onShowProviders: () => void;
  /** What a tool with its own sign-in draws in its place in the list (Claude Code, Codex): given, those two stand here too. */
  readonly signIn?: (key: string) => ReactNode;
  /** What a tool that signs in by itself draws under its sign-in, to add another account of it. */
  readonly ownAccounts?: (key: string, daemon: string) => ReactNode;
}) {
  const router = useOptionalRouter();
  const daemon = router !== null && 'daemon' in router.route ? router.route.daemon : undefined;
  const tools = otherTools(catalog, signIn !== undefined);
  if (tools.length === 0) return null;
  return (
    <ul className="fy-lg-tiles" data-add-login-tools="">
      {tools.map(tool =>
        signIn !== undefined && HARNESSES.includes(tool.key) ? (
          <li key={tool.key} className="col-span-full flex min-w-0" data-other-tool={tool.key}>
            <div className={TILE_STATIC} data-other-tool-button={tool.key}>
              {signIn(tool.key)}
            </div>
          </li>
        ) : tool.ownSignIn === true ? (
          <MachineToolTile
            key={tool.key}
            tool={tool}
            daemon={daemon}
            router={router}
            ownAccounts={ownAccounts}
            onUseKey={() => (providersOfTool(catalog, tool.key).length > 0 ? onPick(tool.key) : onShowProviders())}
          />
        ) : tool.machine === true ? (
          <MachineToolTile key={tool.key} tool={tool} daemon={daemon} router={router} />
        ) : (
          <ProviderToolTile
            key={tool.key}
            catalog={catalog}
            tool={tool}
            daemon={daemon}
            onPick={onPick}
            onShowProviders={onShowProviders}
          />
        ),
      )}
    </ul>
  );
}
