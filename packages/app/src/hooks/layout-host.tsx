import { type CSSProperties, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import type { Route } from '../router/routes.ts';
import { useRuntimeVersion, useShell } from '../shell/context.tsx';
import { PluginView } from '../shell/views.tsx';
import type { LayoutPlan, PlannedNode, PlannedView } from './layout-data.ts';
import { planLayout } from './layout-data.ts';

/** The screens a plugin layout may stand in for. Settings, the machine list and every error page always stay the app's own. */
const isLayoutRoute = (route: Route): boolean => route.kind === 'screen' || route.kind === 'daemon-home';

/** How a leaf is drawn: by default the app's own plugin view, the same one a page or a panel slot draws. */
type DrawView = (node: PlannedView, daemon: string) => ReactNode;
const drawPluginView: DrawView = (node, daemon) => (
  <PluginView
    daemon={daemon}
    id={node.view}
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
}: {
  readonly node: PlannedNode;
  readonly daemon: string;
  readonly draw: DrawView;
}): ReactNode {
  if (node.kind === 'view')
    return (
      <div className="min-h-0 min-w-0 flex-1" data-plugin-layout-view={`${node.plugin}.${node.view}`}>
        {draw(node, daemon)}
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
          <Node daemon={daemon} draw={draw} node={child.node} />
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
  const normal = (
    <button
      className="fy-btn fy-btn--quiet"
      data-use-normal-layout=""
      onClick={() => runtime.home.setLayoutOn(false)}
      type="button"
    >
      Use normal layout
    </button>
  );
  if (home === undefined)
    return (
      <>
        <Notice action={normal}>
          Choose a home machine in Settings to use a plugin layout. Showing the normal layout.
        </Notice>
        {children}
      </>
    );
  if (offered === undefined)
    return (
      <>
        <Notice action={normal}>The home machine offers no layout right now. Showing the normal layout.</Notice>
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
        <Notice action={normal}>{planned.why} Showing the normal layout.</Notice>
        {children}
      </>
    );
  return <Planned daemon={daemon} draw={draw} normal={normal} plan={planned.plan} title={offered.title} />;
}

function Planned({
  plan,
  title,
  daemon,
  normal,
  draw,
}: {
  readonly draw: DrawView;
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
      <Node daemon={daemon} draw={draw} node={plan.tree} />
    </div>
  );
}
