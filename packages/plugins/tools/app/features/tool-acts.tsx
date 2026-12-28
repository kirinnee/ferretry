/**
 * The RULES group of the Tools tab (point 129): for each install of a tool with a login (kubectl, argocd, aws, …) one row per kind of
 * act, each Off or Ask me (On only where it can be), and the yes that lasts, with a button to take it back. A press writes the row at
 * once; the daemon's answer, or the owner's hold on a loosening, is what stays. Only Off and Ask me are offered where On cannot be.
 */
import { SettingGroup } from '@ferretry/app';
import { Badge, Button } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import {
  isToolHeld,
  ROW_NAMES,
  type RowSetting,
  ToolsEndpoints,
  type ToolActsInstall,
  type ToolActsRow,
} from '../../contract/index.ts';
import { reasonOf, type ToolsClient } from '../lib/tools-api.ts';
import { Row } from './tool-row.tsx';
import { useActs } from './use-acts.ts';

const WORDS: Readonly<Record<RowSetting, string>> = { off: 'Off', ask: 'Ask me', on: 'On' };

export function ToolActs({ client, project }: { readonly client: ToolsClient; readonly project: string }) {
  const api = endpointsClient(ToolsEndpoints, client);
  const { acts, failed, reload } = useActs(client, project);
  const [said, setSaid] = useState<Readonly<Record<string, string>>>({});
  // A row whose press has not been answered yet: its buttons wait, so a second press cannot cross the first.
  const [pressed, setPressed] = useState<Readonly<Record<string, true>>>({});
  if (acts === undefined)
    return failed ? (
      <SettingGroup label="What ferrets may do with a tool that has a login">
        <li className="py-3 pl-panel pr-1 text-meta text-fg-soft" role="status">
          The rules for tools with a login could not be read. They stay as they were; this page tries again by itself.
        </li>
      </SettingGroup>
    ) : null;
  if (acts.installs.length === 0) return null;

  const hold = async (key: string, work: () => Promise<void>) => {
    setPressed(known => ({ ...known, [key]: true }));
    try {
      await work();
    } finally {
      setPressed(known => {
        const { [key]: _done, ...rest } = known;
        return rest;
      });
    }
  };

  const say = (key: string, words: string | undefined) =>
    setSaid(known => {
      const { [key]: _old, ...rest } = known;
      return words === undefined ? rest : { ...rest, [key]: words };
    });

  const choose = async (install: ToolActsInstall, row: ToolActsRow, setting: RowSetting) => {
    const key = `${install.tool}/${install.install}/${row.kind}`;
    say(key, undefined);
    await hold(key, async () => {
      try {
        const answer = await api.setAct({
          body: { project, tool: install.tool, install: install.install, kind: row.kind, setting },
        });
        if (isToolHeld(answer)) say(key, answer.sentence);
      } catch (reason) {
        say(key, reasonOf(reason));
      }
      await reload();
    });
  };

  const takeBack = async (install: ToolActsInstall, id: string) => {
    const key = `${install.tool}/${install.install}/${id}`;
    say(key, undefined);
    await hold(key, async () => {
      try {
        await api.takeBack({ body: { id } });
      } catch (reason) {
        say(key, reasonOf(reason));
      }
      await reload();
    });
  };

  return (
    <>
      {acts.installs.map(install => (
        <SettingGroup key={`${install.tool}/${install.install}`} label={`What ferrets may do with ${install.program}`}>
          {install.rows.map(row => {
            const key = `${install.tool}/${install.install}/${row.kind}`;
            return (
              <Row
                key={row.kind}
                mark="row"
                title={ROW_NAMES[row.kind]}
                lines={said[key] === undefined ? [] : [said[key]]}
                badge={<Badge tone={row.setting === 'off' ? 'warn' : 'neutral'}>{WORDS[row.setting]}</Badge>}
                action={
                  <fieldset
                    className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0"
                    aria-label={ROW_NAMES[row.kind]}
                    disabled={pressed[key] === true}
                  >
                    {row.choices.map(choice => (
                      <Button
                        key={choice}
                        type="button"
                        size="sm"
                        aria-pressed={row.setting === choice}
                        {...(row.setting === choice ? { variant: 'primary' as const } : {})}
                        onClick={() => void choose(install, row, choice)}
                      >
                        {WORDS[choice]}
                      </Button>
                    ))}
                  </fieldset>
                }
              />
            );
          })}
          {install.allowed.map(item => {
            const key = `${install.tool}/${install.install}/${item.id}`;
            return (
              <Row
                key={item.id}
                mark="row"
                title="Allowed now"
                lines={[item.text, ...(said[key] === undefined ? [] : [said[key]])]}
                action={
                  <Button
                    type="button"
                    size="sm"
                    disabled={pressed[key] === true}
                    onClick={() => void takeBack(install, item.id)}
                  >
                    Take back
                  </Button>
                }
              />
            );
          })}
          <li className="py-3 pl-panel pr-1 text-meta text-fg-soft">{acts.scope}</li>
        </SettingGroup>
      ))}
    </>
  );
}
