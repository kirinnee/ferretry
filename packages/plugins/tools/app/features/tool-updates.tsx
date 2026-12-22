/**
 * The UPDATES group of the Tools tab (TL-5): for one project, what can move to a newer version, what is building, and what can
 * be undone. "Update" first finds the exact new program and shows both, whole; "Approve update" is the person's yes to exactly
 * that. Undo needs no look: it goes back to what ran before. The row changes at once; the daemon's answer corrects it.
 */
import { SettingGroup } from '@ferretry/app';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { Badge, browserClipboardWriter, Button, CopyButton } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import {
  buildWords,
  isToolHeld,
  ToolsEndpoints,
  type ToolApproval,
  type ToolBuild,
  type ToolUpdateRow,
} from '../../contract/index.ts';
import { reasonOf, type ToolsClient } from '../lib/tools-api.ts';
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
  const api = endpointsClient(ToolsEndpoints, client);
  const { updates, reload } = useUpdates(client, project);
  const [acts, setActs] = useState<Readonly<Record<string, Act>>>({});
  const rows = (updates?.rows ?? []).filter(
    row => row.next !== undefined || row.undo !== undefined || row.build !== undefined,
  );
  if (updates === undefined || (rows.length === 0 && updates.unavailable === undefined)) return null;

  const setAct = (tool: string, act: Act | undefined) =>
    setActs(known => {
      const { [`${project}/${tool}`]: _old, ...rest } = known;
      return act === undefined ? rest : { ...rest, [`${project}/${tool}`]: act };
    });

  const look = async (row: ToolUpdateRow) => {
    setAct(row.tool, { state: 'looking', kind: 'update' });
    try {
      const offer = await api.offer({ quiet: true, query: { project, tool: row.tool } });
      setAct(row.tool, { state: 'confirm', kind: 'update', offer });
    } catch (reason) {
      setAct(row.tool, { state: 'failed', kind: 'update', words: reasonOf(reason) });
    }
  };

  const send = async (row: ToolUpdateRow, kind: Act['kind'], approve?: ToolApproval) => {
    setAct(row.tool, { state: 'going', kind });
    let after: Act | undefined;
    try {
      const answer =
        approve === undefined
          ? await api.undo({ body: { project, tool: row.tool } })
          : await api.update({ body: { project, tool: row.tool, approve } });
      if (isToolHeld(answer)) after = { state: 'held', kind, words: answer.sentence };
    } catch (reason) {
      after = { state: 'failed', kind, words: reasonOf(reason) };
    }
    // The row keeps saying what was pressed until the new state has been read.
    await reload();
    setAct(row.tool, after);
  };

  const button = (label: string, press: () => void, primary = false): ReactNode => (
    <Button type="button" size="sm" {...(primary ? { variant: 'primary' as const } : {})} onClick={press}>
      {label}
    </Button>
  );

  /** One program, whole: its revision and hash wrap on a phone and copy with one press. */
  const program = (which: 'Now' | 'New', tool: string, from: ToolBuild): ReactNode => (
    <span className="flex min-w-0 flex-col" data-tool-program={which}>
      {buildWords(from).map(words => {
        const [kind, ...rest] = words.split(' ');
        const value = rest.join(' ');
        return (
          <span key={kind} className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 break-all">
              <span className="text-fg">
                {which} {kind}
              </span>{' '}
              <span className="select-all font-mono">{value}</span>
            </span>
            <CopyButton
              touch
              label={`Copy the ${kind} of the ${which === 'Now' ? 'current' : 'new'} ${tool}`}
              text={value}
              write={browserClipboardWriter()}
            />
          </span>
        );
      })}
    </span>
  );

  const actions = (row: ToolUpdateRow, act: Act | undefined): ReactNode => {
    if (act?.state === 'looking' || act?.state === 'going') return null;
    const offer = act?.state === 'confirm' ? act.offer : undefined;
    if (offer !== undefined)
      return (
        <div className="flex flex-wrap items-center gap-2">
          {button('Approve update', () => void send(row, 'update', offer), true)}
          {button('Cancel', () => setAct(row.tool, undefined))}
        </div>
      );
    const view = updateView(row, act);
    if (!view.update && !view.undo && !view.retry) return null;
    const same = { install: row.install, from: row.current, to: row.current };
    return (
      <div className="flex flex-wrap items-center gap-2">
        {view.update ? button('Update', () => void look(row), true) : null}
        {view.retry ? button('Try again', () => void send(row, 'update', same)) : null}
        {view.undo ? button('Undo', () => void send(row, 'undo')) : null}
      </div>
    );
  };

  return (
    <SettingGroup label="Updates">
      {rows.map(row => {
        const act = acts[`${project}/${row.tool}`];
        const view = updateView(row, act);
        const offer = act?.state === 'confirm' ? act.offer : undefined;
        return (
          <Row
            key={row.tool}
            mark="update"
            title={titleOf(row.tool)}
            badge={<Badge tone={view.badge.tone}>{view.badge.words}</Badge>}
            lines={[
              ...view.lines,
              ...(offer === undefined
                ? []
                : [program('Now', row.tool, offer.from), program('New', row.tool, offer.to)]),
            ]}
            action={actions(row, act)}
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
