import { type PluginFactsView, usePluginFacts, useViewPlace } from '@ferretry/app';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';

/**
 * The top of Settings › General › Plugins, through the slot `plugins.notice`: only what the page must say first about the
 * machine's list of plugins. A list this app did NOT TRUST runs nothing of it here (an alarm); a list this app KEPT from an earlier
 * read because the last one failed is old, not wrong (one quiet line). Nothing else, and nothing when the list is fine.
 */
export function ListNotice({ view }: { readonly view: PluginFactsView }) {
  if (view.status === 'refused')
    return (
      <p className="m-0 px-1 text-cell font-semibold text-err" data-plugins-refused="" role="alert">
        This machine&rsquo;s plugin list was not trusted, so nothing it serves runs here: {view.why}.
      </p>
    );
  if (view.status === 'ready' && view.why !== undefined)
    return (
      <p className="m-0 px-1 text-cell text-muted" data-plugins-old-list="" role="status">
        Showing the last list this app read ({view.why}).
      </p>
    );
  const parked = view.plugins.filter(plugin => plugin.state === 'parked');
  if (view.status === 'ready' && parked.length > 0)
    return (
      <p className="m-0 px-1 text-cell text-muted" data-plugins-parked="" role="status">
        Parked: {parked.map(plugin => plugin.id).join(', ')}.
      </p>
    );
  return null;
}

export const ListNoticePanel: AppComponent<PanelProps> = function ListNoticePanel() {
  const place = useViewPlace();
  const view = usePluginFacts(place?.daemon ?? '');
  return place === null ? null : <ListNotice view={view} />;
};
