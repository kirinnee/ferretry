import { type CSSProperties, type ReactNode, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Route } from '../router/routes.ts';
import { useRuntimeVersion, useShell } from '../shell/context.tsx';
import { PluginView } from '../shell/views.tsx';
import type { LayoutPlan, PlannedNode, PlannedView } from './layout-data.ts';
import { planLayout } from './layout-data.ts';

/** The screens a plugin layout may stand in for. Settings, the machine list and every error page always stay the app's own. */
const isLayoutRoute = (route: Route): boolean => route.kind === 'screen' || route.kind === 'daemon-home';

/** How a leaf is drawn: by default the app's own plugin view, the same one a page or a panel slot draws. */
export type DrawView = (node: PlannedView, daemon: string, onUnavailable: (reason: string) => void) => ReactNode;
const drawPluginView: DrawView = (node, daemon, onUnavailable) => (
  <PluginView
    daemon={daemon}
    id={node.view}
    onUnavailable={onUnavailable}
    plugin={node.plugin}
    props={node.section === 'screens' ? { params: {} } : {}}
    section={node.section}
    shared={node.section === 'panels'}
  />
);

/** One planned node: a split lays its children out by weight, a leaf is an existing view of the machine on screen. */
function Node({
  node,
  daemon,
  draw,
  onUnavailable,
}: {
  readonly node: PlannedNode;
  readonly daemon: string;
  readonly draw: DrawView;
  readonly onUnavailable: (reason: string) => void;
}): ReactNode {
  if (node.kind === 'view')
    return (
      <div className="min-h-0 min-w-0 flex-1" data-plugin-layout-view={`${node.plugin}.${node.view}`}>
        {draw(node, daemon, onUnavailable)}
      </div>
    );
  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 gap-2 ${node.axis === 'row' ? 'flex-col md:flex-row' : 'flex-col'}`}
      data-plugin-layout-split={node.axis}
    >
      {node.children.map((child, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the plan is fixed while it is drawn.
          key={index}
          className="flex min-h-0 min-w-0"
          style={{ flex: `${child.weight} 1 0%` }}
        >
          <Node daemon={daemon} draw={draw} node={child.node} onUnavailable={onUnavailable} />
        </div>
      ))}
    </div>
  );
}

function Notice({ children, action }: { readonly children: ReactNode; readonly action?: ReactNode }) {
  return (
    <div
      className="fy-shell-line fy-shell-line--warn flex flex-wrap items-center gap-2"
      data-plugin-layout-notice=""
      role="status"
    >
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

/**
 * THE PLUGIN LAYOUT (P3). When this device has switched it on, the HOME machine's plugin offers a layout the app can draw,
 * and the route is one a layout may stand in for, the main area draws that layout's views instead of the page. Everything
 * else is the app's: the machine picker, the drawer, Settings and the bar below ("Use normal layout") are outside the
 * plugin's area and work whatever the plugin does. If the plugin is slow, broken, revoked or its layout names a view this app
 * lacks, the normal page is drawn at once, with the reason said above it. Off by default; off restores the normal page.
 */
export function PluginLayoutHost({
  route,
  daemon,
  children,
  draw = drawPluginView,
}: {
  readonly route: Route;
  /** The machine on screen: the layout holds ITS views, whichever machine is home. */
  readonly daemon: string | undefined;
  readonly children: ReactNode;
  /** Draws one leaf; tests stand in for the app's plugin view. */
  readonly draw?: DrawView;
}) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  useSyncExternalStore(runtime.home.subscribe, runtime.home.version);
  const version = useSyncExternalStore(runtime.loading.subscribe, runtime.loading.version);
  const home = runtime.home.get();
  const on = runtime.home.layoutOn();
  // A view that cannot be drawn on the machine on screen sends the whole layout back to the normal page, once, saying why.
  // It is remembered per machine and layout, so switching machines gives the layout a fresh chance.
  // The machine and layout whose views were last drawn, so a dropped connection keeps the layout it already drew.
  const drawn = useRef<string | undefined>(undefined);
  const [failure, setFailure] = useState<{ readonly at: string; readonly reason: string } | undefined>(undefined);
  const offered = useMemo(() => {
    void version;
    if (home === undefined) return undefined;
    return runtime.loading
      .plugins(home)
      .flatMap(plugin => {
        const { described, resolution, entry } = plugin;
        if (resolution.kind !== 'fetched' || described === undefined || 'failed' in described) return [];
        const layout = described.hooks?.layout;
        return layout === undefined ? [] : [{ plugin: entry.id, title: described.title, layout }];
      })
      .sort((a, b) => a.plugin.localeCompare(b.plugin))[0];
  }, [home, runtime, version]);
  if (!on || !isLayoutRoute(route) || daemon === undefined) return children;
  const control = (label: string) => (
    <button
      className="fy-btn fy-btn--quiet"
      data-use-normal-layout=""
      onClick={() => {
        setFailure(undefined);
        runtime.home.setLayoutOn(false);
      }}
      type="button"
    >
      {label}
    </button>
  );
  // The bar over a layout that IS showing offers the normal layout; a notice that already shows the normal page offers
  // to stop trying the plugin layout, since "use normal layout" would be what it is already doing.
  const normal = control('Use normal layout');
  const off = control('Turn off plugin layout');
  if (home === undefined)
    return (
      <>
        <Notice action={off}>
          Choose a home machine in Settings to use a plugin layout. Showing the normal layout.
        </Notice>
        {children}
      </>
    );
  if (offered === undefined)
    return (
      <>
        <Notice action={off}>The home machine offers no layout right now. Showing the normal layout.</Notice>
        {children}
      </>
    );
  const known = (plugin: string, section: 'screens' | 'panels', view: string): boolean => {
    const surface = runtime.surfaces.find(entry => entry.id === plugin);
    const ui = surface?.manifest.ui;
    return ((section === 'screens' ? ui?.screens : ui?.panels) ?? []).some(item => item.id === view);
  };
  const planned = planLayout(offered.layout, known);
  if (!planned.ok)
    return (
      <>
        <Notice action={off}>{planned.why} Showing the normal layout.</Notice>
        {children}
      </>
    );
  const at = `${daemon}\u0000${offered.plugin}\u0000${planned.plan.id}`;
  // Every view the layout names must be available on THIS machine now: present, on, and not blocked or still starting.
  const missing = firstUnavailable(planned.plan.tree, plugin => {
    if (runtime.uiHidden(daemon, plugin)) return `${plugin} is turned off on this machine`;
    const blocked = runtime.blockedLine(daemon, plugin);
    if (blocked === undefined) return undefined;
    // The machine has not answered yet (an app start, a reconnect) is a wait, not a verdict: the layout stays and its views
    // draw their own loader. So is a machine that drops after the layout was drawn: it keeps what it drew, as a view does.
    if (runtime.waiting(daemon, plugin)) return undefined;
    if (drawn.current === at && runtime.connection(daemon).kind === 'unreachable') return undefined;
    return `${plugin}: ${blocked}`;
  });
  const reason = missing ?? (failure?.at === at ? failure.reason : undefined);
  drawn.current = reason === undefined ? at : undefined;
  if (reason !== undefined)
    return (
      <>
        <Notice action={off}>
          This layout cannot be shown on this machine: {reason.replace(/[.\s]+$/u, '')}. Showing the normal layout.
        </Notice>
        {children}
      </>
    );
  return (
    <Planned
      daemon={daemon}
      draw={draw}
      normal={normal}
      onUnavailable={why => setFailure(current => (current?.at === at ? current : { at, reason: why }))}
      plan={planned.plan}
      title={offered.title}
    />
  );
}

/** The first view of the layout that `problem` finds a fault with, as the words that say so. */
function firstUnavailable(node: PlannedNode, problem: (plugin: string) => string | undefined): string | undefined {
  if (node.kind === 'view') return problem(node.plugin);
  for (const child of node.children) {
    const found = firstUnavailable(child.node, problem);
    if (found !== undefined) return found;
  }
  return undefined;
}

function Planned({
  plan,
  title,
  daemon,
  normal,
  draw,
  onUnavailable,
}: {
  readonly draw: DrawView;
  readonly onUnavailable: (reason: string) => void;
  readonly plan: LayoutPlan;
  readonly title: string;
  readonly daemon: string;
  readonly normal: ReactNode;
}) {
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-plugin-layout={plan.id}
      style={plan.colours as CSSProperties}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm text-text-soft" data-plugin-layout-bar="">
        <span className="min-w-0 flex-1">Layout from {title}</span>
        {normal}
      </div>
      <Node daemon={daemon} draw={draw} node={plan.tree} onUnavailable={onUnavailable} />
    </div>
  );
}
