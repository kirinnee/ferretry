import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { ActionButton } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import { TUNNEL_PROGRAM_SLOT, type TunnelProgramPanelState } from '../../../contract/index.ts';

const ELSEWHERE =
  'Got it another way? Press Check again. If it is still not found, set FY_CLOUDFLARED to its full path and restart the daemon.';
const CLOUDFLARED_DOWNLOADS =
  'https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/';

/**
 * The ways without the press. One closed line while the press is there; open where there is no press, or it failed; out of sight (its place
 * is kept, so nothing jumps) while the press works.
 */
function OtherWays({
  state,
  onAgain,
}: {
  readonly state: TunnelProgramPanelState;
  readonly onAgain: () => Promise<void>;
}) {
  const stands = state === 'none' || state === 'failed';
  const [open, setOpen] = useState(stands);
  useEffect(() => {
    if (state !== 'installing') setOpen(stands);
  }, [state, stands]);
  return (
    <details
      className={`mt-2 min-w-0 ${state === 'installing' ? 'invisible' : ''}`}
      open={open}
      onToggle={event => setOpen(event.currentTarget.open)}
      data-tunnel-other-ways=""
    >
      <summary className="relative cursor-pointer text-meta leading-tight text-muted after:absolute after:inset-x-0 after:-bottom-4 after:-top-3 after:content-['']">
        Other ways to install it
      </summary>
      <div className="relative mt-2 flex min-w-0 flex-col gap-1">
        <p className="m-0 text-meta leading-tight text-fg">
          With Homebrew: <code className="font-mono">brew install cloudflared</code>.{' '}
          <a
            className="inline-flex min-h-[44px] items-center text-accent underline sm:min-h-0"
            href={CLOUDFLARED_DOWNLOADS}
            target="_blank"
            rel="noreferrer noopener"
          >
            Cloudflare’s own page
          </a>
        </p>
        <p className="m-0 text-meta leading-tight text-muted">{ELSEWHERE}</p>
        <div className="mt-1">
          <ActionButton
            type="button"
            variant="secondary"
            size="sm"
            className="min-h-[44px]"
            busyLabel="Checking…"
            onAction={onAgain}
          >
            Check again
          </ActionButton>
        </div>
      </div>
    </details>
  );
}

/**
 * How the tunnel's program gets onto the machine: the press that installs it (Onboarding's panel, in `connections.tunnel-program`) where one
 * is placed, and the other ways under it.
 */
export function TunnelProgram({
  daemon,
  onInstalled,
  onAgain,
}: {
  readonly daemon: string | undefined;
  readonly onInstalled: () => Promise<void>;
  readonly onAgain: () => Promise<void>;
}) {
  return daemon === undefined ? (
    <OtherWays state="none" onAgain={onAgain} />
  ) : (
    <WithPress daemon={daemon} onInstalled={onInstalled} onAgain={onAgain} />
  );
}

function WithPress({
  daemon,
  onInstalled,
  onAgain,
}: {
  readonly daemon: string;
  readonly onInstalled: () => Promise<void>;
  readonly onAgain: () => Promise<void>;
}) {
  const placed = useSlotHasUsablePanels(daemon, TUNNEL_PROGRAM_SLOT);
  // Closed until the panel says where it stands: a line that folds up by itself would jump.
  const [state, setState] = useState<TunnelProgramPanelState>('ready');
  if (!placed) return <OtherWays state="none" onAgain={onAgain} />;
  return (
    <>
      <PanelSlot daemon={daemon} slot={TUNNEL_PROGRAM_SLOT} props={{ onInstalled, onState: setState }} />
      <OtherWays state={state} onAgain={onAgain} />
    </>
  );
}
