/**
 * WHAT IS LEFT ON A SIGN-IN THE MACHINE ITSELF HOLDS (Google Antigravity), under Status. It has no login record, so `quotaTogether` cannot
 * know it: the tool's own plugin draws its block in the slot Logins offers for it, and tells this page that it did.
 */
import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { MACHINE_LEFT_SLOT } from '@ferretry/plugin-logins/contract';
import { useCallback, useState } from 'react';

type Tell = (tool: string, shown: boolean) => void;

/** The tools that have a block of their own now, by key. */
export function useToolsWithBlock(): readonly [ReadonlySet<string>, Tell] {
  const [tools, setTools] = useState<ReadonlySet<string>>(new Set());
  const tell = useCallback<Tell>((tool, shown) => {
    setTools(held => {
      if (held.has(tool) === shown) return held;
      const next = new Set(held);
      if (shown) next.add(tool);
      else next.delete(tool);
      return next;
    });
  }, []);
  return [tools, tell];
}

export function MachineLeft({
  daemon,
  shown,
  onShown,
}: {
  readonly daemon: string;
  readonly shown: boolean;
  readonly onShown: Tell;
}) {
  const usable = useSlotHasUsablePanels(daemon, MACHINE_LEFT_SLOT);
  if (!usable) return null;
  return (
    <div className={shown ? 'fy-status-view' : 'hidden'} data-status-machine="">
      <div className="fy-status__makers">
        <PanelSlot daemon={daemon} slot={MACHINE_LEFT_SLOT} props={{ look: 'status', onShown }} />
      </div>
    </div>
  );
}
