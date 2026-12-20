/**
 * `registry.add-list` — the MCP Registry's row in "Add a registry": a title, one line, where it stands and its own action.
 * The page is Registries'; this row asks its own plugin for its own state, so a machine without this plugin has no row.
 */
import { Button } from '@ferretry/app/ui';
import type { AppComponent, PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import type { AddListState } from '@ferretry/plugin-registry/contract';
import { useMcpRegistryRow } from '../lib/use-status.ts';
import {
  ADD_LABEL,
  BADGE_OF,
  lineOf,
  REMOVE_HINT,
  REMOVE_LABEL,
  ROW_TITLE,
  SWITCH_FAILED,
  TONE_OF,
} from '../lib/words.ts';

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
          disabled={busy}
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
    </div>
  );
}

export const createMcpRegistryPanel = (client: PluginClient): AppComponent<PanelProps> =>
  function McpRegistryPanel() {
    return <McpRegistryRow client={client} />;
  };
