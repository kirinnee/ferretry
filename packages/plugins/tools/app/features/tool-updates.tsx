/**
 * The UPDATES group of the Tools tab (TL-5): for one project, what can move to a newer version, what is building, and what can
 * be undone. A press is the person's approval: the row has already said from which version to which. The row changes at once;
 * the daemon's answer corrects it.
 */
import { SettingGroup } from '@ferretry/app';
import { Badge, Button } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import type { ToolUpdateRow } from '../../contract/index.ts';
import { reasonOf, type ToolsClient, undoTool, updateTool } from '../lib/tools-api.ts';
import { type UpdateAct as Act, updateView } from '../lib/tools-model.ts';
import { Row } from './tool-row.tsx';
import { useUpdates } from './use-updates.ts';

export function ToolUpdates({
  client,
  project,
  titleOf,
}: {
  readonly client: ToolsClient;
  readonly project: string;
  readonly titleOf: (tool: string) => string;
}) {
  const { updates, reload } = useUpdates(client, project);
  const [acts, setActs] = useState<Readonly<Record<string, Act>>>({});
  const rows = (updates?.rows ?? []).filter(
    row => row.next !== undefined || row.undo !== undefined || row.build !== undefined,
  );
  if (updates === undefined || (rows.length === 0 && updates.unavailable === undefined)) return null;

  const run = async (row: ToolUpdateRow, kind: Act['kind'], to: string) => {
    const key = `${project}/${row.tool}`;
    const set = (act: Act | undefined) =>
      setActs(known => {
        const { [key]: _old, ...rest } = known;
        return act === undefined ? rest : { ...rest, [key]: act };
      });
    set({ state: 'going', kind });
    let after: Act | undefined;
    try {
      // "Try again" asks for the version already pinned, which only starts its build again.
      const held =
        kind === 'undo'
          ? await undoTool(client, { project, tool: row.tool })
          : await updateTool(client, { project, tool: row.tool, to });
      if (held !== undefined) after = { state: 'held', kind, words: held };
    } catch (reason) {
      after = { state: 'failed', kind, words: reasonOf(reason) };
    }
    // The row keeps saying what was pressed until the new state has been read.
    await reload();
    set(after);
  };

  const button = (row: ToolUpdateRow, kind: Act['kind'], label: string, to = ''): ReactNode => (
    <Button
      type="button"
      size="sm"
      {...(label === 'Update' ? { variant: 'primary' as const } : {})}
      onClick={() => void run(row, kind, to)}
    >
      {label}
    </Button>
  );

  return (
    <SettingGroup label="Updates">
      {rows.map(row => {
        const act = acts[`${project}/${row.tool}`];
        const view = updateView(row, act);
        return (
          <Row
            key={row.tool}
            mark="update"
            title={titleOf(row.tool)}
            badge={<Badge tone={view.badge.tone}>{view.badge.words}</Badge>}
            lines={view.lines}
            action={
              act?.state === 'going' || (!view.update && !view.undo && !view.retry) ? null : (
                <div className="flex flex-wrap gap-2">
                  {view.update ? button(row, 'update', 'Update', row.next?.rev) : null}
                  {view.retry ? button(row, 'update', 'Try again', row.pinned) : null}
                  {view.undo ? button(row, 'undo', 'Undo') : null}
                </div>
              )
            }
          />
        );
      })}
      {updates.unavailable === undefined ? null : (
        <li className="py-3 pl-panel pr-1 text-meta text-fg-soft" role="status">
          Could not look for newer versions: {updates.unavailable}
        </li>
      )}
    </SettingGroup>
  );
}
