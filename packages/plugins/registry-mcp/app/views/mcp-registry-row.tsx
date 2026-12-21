/**
 * `registry.add-list` — the MCP Registry's row in "Add a registry": a title, one line, where it stands and its own action.
 * The page is Registries'; this row asks its own plugin for its own state, so a machine without this plugin has no row.
 */
import { Button } from '@ferretry/app/ui';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { WILL_INSTALL_LINE, type AddListState } from '@ferretry/plugin-registry/contract';
import { useMcpRegistryRow } from '../lib/use-status.ts';
import { useMcpRegistryOffers } from '../lib/use-offers.ts';
import {
  ADD_LABEL,
  BADGE_OF,
  lineOf,
  OFFERS_DETAIL,
  OFFERS_HEADING,
  OFFERS_KIND,
  OFFERS_LOADING,
  OFFERS_MORE,
  OFFERS_NOTE,
  OFFERS_UNAVAILABLE,
  REMOVE_HINT,
  REMOVE_LABEL,
  ROW_TITLE,
  SWITCH_FAILED,
  TONE_OF,
} from '../lib/words.ts';

/** A server name that, when the column is narrow, breaks after a `/`, `.` or `-` before it breaks inside a word. */
const BREAKABLE = /(?<=[/.-])/u;
function Name({ text }: { readonly text: string }) {
  let start = 0;
  return (
    <>
      {text.split(BREAKABLE).map(part => {
        // A part's place in the name is its key: stable, and never the same for two parts.
        const key = start;
        start += part.length;
        return (
          <span key={key}>
            {part}
            <wbr />
          </span>
        );
      })}
    </>
  );
}

export function McpRegistryRow({
  client,
  pollMs,
  failedPollMs,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  /** How often the row asks while the first read runs; a test shortens it. */
  readonly pollMs?: number;
  /** How often it asks again after a failed read; a test shortens it. */
  readonly failedPollMs?: number;
}) {
  const { status, busy, failed, set } = useMcpRegistryRow(client, pollMs, failedPollMs);
  const offers = useMcpRegistryOffers(client, status?.state === 'off');
  // Nothing is drawn until the machine has answered once: a row that says "off" and then "on" is a flicker, not a state.
  if (status === undefined) return null;
  const state: AddListState = status.state;
  return (
    <div
      className="kt-panel flex min-w-0 flex-wrap items-center gap-xs px-control-x py-2"
      data-add-list="mcp-registry"
      data-state={state}
    >
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-xs">
          <span className="min-w-0 truncate font-semibold">{ROW_TITLE}</span>
          {state === 'off' ? null : (
            <span className="kt-badge" data-tone={TONE_OF[state]}>
              <span className="kt-badge__text">{BADGE_OF[state]}</span>
            </span>
          )}
        </div>
        <p className="m-0 min-w-0 text-meta text-muted" data-add-list-line="">
          {lineOf(status)}
        </p>
        {failed ? (
          <p className="m-0 text-meta text-err" role="alert">
            {SWITCH_FAILED}
          </p>
        ) : null}
      </div>
      {state === 'off' ? (
        <Button
          type="button"
          size="sm"
          variant="primary"
          // Add waits for the first look (names, or why there are none), so nobody adds a list they were not shown.
          disabled={busy || offers === undefined}
          onClick={() => set(true)}
          data-add-list-add=""
        >
          {ADD_LABEL}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          title={REMOVE_HINT}
          onClick={() => set(false)}
          data-add-list-remove=""
        >
          {REMOVE_LABEL}
        </Button>
      )}
      {state === 'off' ? (
        <section className="flex min-w-0 basis-full flex-col gap-xs" aria-label="What it offers" data-will-install="">
          <h4 className="m-0 break-words text-cell font-semibold text-fg">
            {ROW_TITLE} · {OFFERS_HEADING}
          </h4>
          {offers?.state === 'read' && offers.offers.length > 0 ? (
            <>
              <p className="m-0 text-meta text-muted" data-will-install-note="">
                {OFFERS_NOTE}
              </p>
              <ul className="kt-groupcard m-0 list-none p-0" aria-label="Offered items">
                {offers.offers.map(offer => (
                  <li key={offer.name} className="kt-grouprow min-w-0" data-will-install-item={offer.name}>
                    <span className="min-w-0 flex-1 break-words text-cell text-fg">
                      <Name text={offer.name} />
                    </span>
                    <span className="text-meta text-muted">
                      {OFFERS_KIND}
                      {offer.version === undefined ? '' : ` · ${offer.version}`}
                    </span>
                  </li>
                ))}
              </ul>
              {offers.more ? (
                <p className="m-0 text-meta text-muted" data-will-install-more="">
                  {OFFERS_MORE}
                </p>
              ) : null}
            </>
          ) : (
            <>
              {offers === undefined ? (
                <p className="m-0 text-meta text-muted" data-will-install-loading="" aria-live="polite">
                  {OFFERS_LOADING}
                </p>
              ) : /* a sample with no names to show says so, whatever the registry said about more pages */ offers.state ===
                  'unavailable' || offers.offers.length === 0 ? (
                <p className="m-0 text-meta text-muted" data-will-install-unavailable="" role="status">
                  {OFFERS_UNAVAILABLE}
                </p>
              ) : null}
              <ul className="kt-groupcard m-0 list-none p-0" aria-label="Offered items">
                <li className="kt-grouprow min-w-0 flex-wrap gap-x-xs" data-will-install-kind={OFFERS_KIND}>
                  <span className="shrink-0 text-cell text-fg">{OFFERS_KIND}s</span>
                  <span className="min-w-0 flex-1 basis-40 text-meta text-muted">{OFFERS_DETAIL}</span>
                </li>
              </ul>
            </>
          )}
          <p className="m-0 text-cell font-semibold text-warn" data-will-install-line="">
            {WILL_INSTALL_LINE}
          </p>
        </section>
      ) : null}
    </div>
  );
}

export const createMcpRegistryPanel = (client: PluginClient): AppComponent<PanelProps> =>
  function McpRegistryPanel() {
    return <McpRegistryRow client={client} />;
  };
