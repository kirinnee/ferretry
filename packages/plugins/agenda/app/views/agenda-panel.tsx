/**
 * The `ferret.side` panel `ferret-agenda`: one ferret's agenda, its open asks grouped by whose turn it is
 * (`features/agenda/ferret-agenda-list.tsx`). An ask opens on its own page.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { useCallback } from 'react';
import { FerretAgendaList } from '../features/agenda/ferret-agenda-list.tsx';
import { useAgendaOverlay } from '../lib/use-agenda-overlay.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';

function FerretAsks({ runtime, ferret }: { readonly runtime: AgendaRuntime; readonly ferret: string }) {
  const { open: openItem } = useAgendaOverlay();
  const daemon = runtime.connection.daemonId;
  const open = useCallback(
    (row: { readonly id: string }, board: string) => openItem({ daemon, ferret: board, ask: row.id, alone: true }),
    [openItem, daemon],
  );
  return <FerretAgendaList ferret={ferret} onOpen={open} runtime={runtime} />;
}

export function createAgendaPanel(runtime: AgendaRuntime) {
  return function AgendaPanel({ subject }: PanelProps) {
    if (subject === undefined) return null;
    return <FerretAsks ferret={subject} runtime={runtime} />;
  };
}
