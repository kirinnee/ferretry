/**
 * The `conversation.above-composer` panel `ferret-agenda-line`: the agenda line above the composer ("Agenda · 5 need you")
 * for the ferret whose chat this is (the slot's `subject`). It is one line and a way in: a tap opens the oldest ask that waits
 * on the owner, on its own page. The agenda exists only while the ferret works in agenda mode (`GET /v1/ferrets/:ferretId/agenda-mode`):
 * with it off, or with nothing waiting, the panel draws nothing.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { harnessCardShowsAsk } from '@ferretry/core-asks/contract/v2';
import { useEffect, useState } from 'react';
import { useAskList } from '../hooks/use-ask-list.ts';
import { readSessionAgenda } from '../lib/agenda-api.ts';
import { useAgendaLinks } from '../lib/agenda-links.ts';
import { useAgendaOverlay } from '../lib/use-agenda-overlay.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ferretQuery } from '../lib/ask-find.ts';
import { chatLineMode } from '../lib/chat-line-mode.ts';
import { groupAsks } from '../lib/group-asks.ts';
import { needsYouFerrets } from '../lib/needs-you-rows.ts';
import { RouteLink, useHarnessPromptCards } from '../shell.ts';

/**
 * Whether this ferret works in agenda mode; a read that fails says no, so the chat never draws a line it cannot back.
 * `undefined` until the read answers.
 */
const useAgendaMode = (runtime: AgendaRuntime, ferret: string): boolean | undefined => {
  const [mode, setMode] = useState<{ readonly ferret: string; readonly enabled: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    readSessionAgenda(runtime.client, ferret).then(
      read => live && setMode({ ferret, enabled: read.enabled }),
      () => live && setMode({ ferret, enabled: false }),
    );
    return () => {
      live = false;
    };
  }, [runtime, ferret]);
  return mode?.ferret === ferret ? mode.enabled : undefined;
};

function AgendaLine({ runtime, ferret }: { readonly runtime: AgendaRuntime; readonly ferret: string }) {
  const daemon = runtime.connection.daemonId;
  const links = useAgendaLinks();
  const { open: openAgenda } = useAgendaOverlay();
  const { list } = useAskList(runtime, ferretQuery(ferret), { names: false });
  const modeRead = useAgendaMode(runtime, ferret);
  // Tells the app shell whether this chat draws the line, so its side toggle counts the asks only when it does not.
  useEffect(() => {
    if (modeRead === undefined) return undefined;
    chatLineMode.report(daemon, ferret, modeRead);
    return () => chatLineMode.forget(daemon, ferret);
  }, [daemon, ferret, modeRead]);
  // The harness's own card for a ferret's wait on a permission prompt or a dialog, while it is shown in this chat, says what the
  // line would, so the line does not count that wait a second time; the Inbox and the Agenda tab keep it. A card that is not
  // shown (its plugin off or blocked, the prompt unreadable) leaves the wait counted: the line is then the owner's only notice.
  const cards = useHarnessPromptCards(ferret);
  if (modeRead !== true || list.held) return null;
  const rows = list.rows.filter(
    row => !harnessCardShowsAsk({ kind: row.harnessPromptKind, id: row.harnessPromptId }, cards),
  );
  const waiting = needsYouFerrets(rows)[0];
  const open = groupAsks(rows).length;
  if (open === 0) return null;
  const first = waiting?.first ?? rows[0]?.id ?? '';
  return (
    <RouteLink
      className="fy-agenda-line"
      data-agenda-line=""
      onNavigate={() => openAgenda({ daemon, ferret, ask: first })}
      to={links.askInChat(daemon, ferret, first)}
    >
      Agenda ·{' '}
      {waiting === undefined ? `${open} open` : `${waiting.count} ${waiting.count === 1 ? 'needs' : 'need'} you`}
    </RouteLink>
  );
}

export function createAgendaLinePanel(runtime: AgendaRuntime) {
  return function AgendaLinePanel({ subject }: PanelProps) {
    if (subject === undefined || subject === '') return null;
    return <AgendaLine ferret={subject} runtime={runtime} />;
  };
}
