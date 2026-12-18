/**
 * A PANEL ANSWERS A REQUEST FROM ITS HOST (`PanelIntent`, `@ferretry/kernel/manifest`): the ferret page's "+" asks the
 * Terminals panel for a new terminal and the Browser panel for a new page, and neither the page nor the panel imports the
 * other. The workspace claims each action once, including on first mount, so resizing cannot repeat a creation.
 * A detached host without a workspace keeps its original rule: requests already present at mount are not replayed.
 */

import type { PanelIntent } from '@ferretry/kernel/manifest';
import { useEffect, useRef } from 'react';
import { useWorkspaceInstances } from './workspace-instances-context.tsx';

export function usePanelIntent(intent: PanelIntent | undefined, action: string, run: () => void): void {
  const workspace = useWorkspaceInstances();
  const handled = useRef<number | undefined>(intent?.id);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (workspace !== null) {
      if (intent?.action === action && workspace.claimIntent(action, intent.id)) latest.current();
      return;
    }
    if (intent === undefined || intent.id === handled.current) return;
    handled.current = intent.id;
    if (intent.action === action) latest.current();
  }, [intent, action, workspace]);
}
