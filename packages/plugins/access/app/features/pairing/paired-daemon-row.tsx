import { Check, ChevronRight, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { describeListedDaemon } from '@ferretry/plugin-connections/contract';
import type { DaemonConnectionRecord, DaemonId } from '../../shell-pairing.ts';
import { ConfirmStrip } from '../settings/access-kit.tsx';

interface PairedDaemonRowProps {
  readonly connection: DaemonConnectionRecord;
  readonly selected: boolean;
  readonly onSelect: (daemonId: DaemonId) => void;
  readonly onRemove: (daemonId: DaemonId) => void;
}

/**
 * One paired daemon in the list: choose it, or forget it.
 *
 * FORGETTING ASKS FIRST. It deletes this browser's key for that machine, and the only way back is to pair again, so the
 * trash button opens a confirm step that names the machine, with Cancel focused. Only the step's own Forget button calls
 * `onRemove`. A list row never claims a path: it names the daemon, and shows its address only when that is not loopback.
 */
export function PairedDaemonRow({ connection, selected, onSelect, onRemove }: PairedDaemonRowProps) {
  const [confirming, setConfirming] = useState(false);
  const listed = describeListedDaemon({ address: connection.baseUrl, name: connection.daemonName });
  const name = listed.title;
  return (
    <li className="flex min-h-[44px] flex-wrap items-center gap-2 rounded-control border border-border bg-surface-2 px-control-x py-2">
      <button
        type="button"
        className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left hover:text-accent focus-visible:outline-focus focus-visible:outline-offset-focus"
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(connection.daemonId)}
      >
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-accent bg-accent text-accent-fg' : 'border-border-strong text-transparent'}`}
          aria-hidden="true"
        >
          <Check size={13} strokeWidth={3} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-ui font-semibold text-fg">{name}</span>
          {listed.address !== undefined && listed.address !== name && (
            <span className="block truncate font-mono text-meta text-faint">{listed.address}</span>
          )}
        </span>
        <ChevronRight size={16} className="shrink-0 text-faint" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="min-h-[44px] shrink-0 rounded-control px-2 text-ui font-semibold text-warn hover:bg-warn-bg focus-visible:outline-focus focus-visible:outline-offset-focus"
        aria-label={`Forget ${name}`}
        aria-expanded={confirming}
        disabled={confirming}
        onClick={() => setConfirming(true)}
      >
        <Trash2 size={16} aria-hidden="true" />
        <span className="sr-only">Forget</span>
      </button>
      {confirming && (
        <div className="w-full basis-full">
          <ConfirmStrip
            question={`Forget ${name}?`}
            consequence="This browser stops using it and loses its key. To use it again, pair it again."
            confirmLabel="Forget"
            onConfirm={() => onRemove(connection.daemonId)}
            onCancel={() => setConfirming(false)}
          />
        </div>
      )}
    </li>
  );
}
