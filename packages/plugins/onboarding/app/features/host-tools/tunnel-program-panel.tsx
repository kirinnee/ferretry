/**
 * Connections' `connections.tunnel-program` slot: the tunnel is switched on and its program is not on the machine, so it is installed right
 * there, through the same one job as "Computer tools" (the same route, right and passkey). The press says what it does: the program, and
 * then the tunnel. Once the program is there by THIS press the card is told, once, and tries the tunnel again; a page loaded anew, or a
 * second page, only sees that the program is there and starts nothing.
 *
 * A device that may not install, and a machine with nothing to load, draws nothing here: the card's own sentence and link stand.
 */
import { DaemonCallError } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { isTunnelProgramSlotProps } from '@ferretry/plugin-connections/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  type InstallJob,
  InstallJobSchema,
  type ToolRow,
  type ToolsView,
  ToolsViewSchema,
} from '../../../contract/index.ts';
import { isTickable, FAILED_WORDS } from './tools-model.ts';

const PROGRAM = 'cloudflared' as const;
export const TUNNEL_INSTALL_LABEL = 'Install and turn on the tunnel';
export const TUNNEL_INSTALLING_WORDS = 'Installing cloudflared…';
export const TUNNEL_OTHER_JOB_WORDS = 'Another install is running on this computer. Nothing was changed.';

/** What the press gets, before it is pressed: where from and how much. */
const sourceWords = (row: ToolRow): string =>
  row.load === undefined ? 'From Homebrew.' : `From Cloudflare: version ${row.load.version}, ${row.load.sizeMb} MB.`;

const wordsOf = (cause: unknown): string =>
  cause instanceof DaemonCallError || (cause instanceof Error && cause.message.trim() !== '')
    ? (cause as Error).message
    : 'The machine did not start the install.';

export function TunnelProgramPanel({
  read,
  install,
  onInstalled,
  pollMs = 1000,
}: {
  readonly read: () => Promise<ToolsView>;
  readonly install: () => Promise<InstallJob>;
  readonly onInstalled: () => void;
  readonly pollMs?: number;
}): ReactNode {
  const [row, setRow] = useState<ToolRow | undefined>();
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | undefined>();
  /** The job this panel's own press started; only its end is told to the card, and only once. */
  const [mine, setMine] = useState<string | undefined>();
  const live = useRef(true);
  const tell = useRef(onInstalled);
  tell.current = onInstalled;
  useEffect(() => {
    live.current = true;
    read().then(
      view => {
        if (live.current) setRow(view.tools.find(tool => tool.id === PROGRAM));
      },
      () => undefined,
    );
    return () => {
      live.current = false;
    };
  }, [read]);

  /** What a job says of this program. `true` once there is nothing more to wait for. */
  const heard = useCallback((job: InstallJob | undefined): boolean => {
    const tool = job?.tools.find(entry => entry.id === PROGRAM);
    if (job?.state === 'running' && tool !== undefined && tool.state !== 'here' && tool.state !== 'failed')
      return false;
    setMine(undefined);
    setBusy(false);
    if (tool?.state === 'here') tell.current();
    else setSaid(tool?.why ?? FAILED_WORDS);
    return true;
  }, []);

  useEffect(() => {
    if (mine === undefined) return;
    let ended = false;
    const timer = setInterval(() => {
      read().then(
        view => {
          if (ended || !live.current) return;
          // Another job, or none (the daemon was restarted): the machine's own reading decides.
          const here = view.tools.find(tool => tool.id === PROGRAM);
          const looked: InstallJob = {
            id: mine,
            state: 'finished',
            tools: [{ id: PROGRAM, state: here?.state === 'present' && here.load === undefined ? 'here' : 'failed' }],
          };
          const job = view.job?.id === mine ? view.job : looked;
          if (heard(job)) ended = true;
        },
        () => undefined,
      );
    }, pollMs);
    return () => {
      ended = true;
      clearInterval(timer);
    };
  }, [mine, read, heard, pollMs]);

  const press = useCallback((): void => {
    if (busy) return;
    setBusy(true);
    setSaid(undefined);
    install().then(
      job => {
        if (!live.current) return;
        if (!job.tools.some(tool => tool.id === PROGRAM)) {
          setBusy(false);
          setSaid(TUNNEL_OTHER_JOB_WORDS);
        } else if (!heard(job)) setMine(job.id);
      },
      cause => {
        if (!live.current) return;
        setBusy(false);
        setSaid(wordsOf(cause));
      },
    );
  }, [busy, install, heard]);

  if (row === undefined || !isTickable(row, 'system')) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-tunnel-program="">
      <p className="m-0 text-meta leading-tight text-muted">{sourceWords(row)}</p>
      {said === undefined ? null : (
        <p className="m-0 text-meta leading-tight text-err" role="alert" data-tunnel-program-said="">
          {said}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          className="min-h-[44px]"
          disabled={busy}
          onClick={press}
          data-tunnel-program-install=""
        >
          {busy ? TUNNEL_INSTALLING_WORDS : TUNNEL_INSTALL_LABEL}
        </Button>
      </div>
    </div>
  );
}

export const createTunnelProgramPanel = (client: PluginClient) => {
  const read = async (): Promise<ToolsView> =>
    ToolsViewSchema.parse(await client.call('GET /v1/onboarding/tools', { quiet: true }));
  const install = async (): Promise<InstallJob> =>
    InstallJobSchema.parse(await client.call('POST /v1/onboarding/tools/install', { body: { tools: [PROGRAM] } }));
  return function TunnelProgramSlotPanel(props: PanelProps): ReactNode {
    return isTunnelProgramSlotProps(props) ? (
      <TunnelProgramPanel read={read} install={install} onInstalled={props.onInstalled} />
    ) : null;
  };
};
