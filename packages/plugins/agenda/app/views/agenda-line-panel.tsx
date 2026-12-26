/**
 * The `conversation.above-composer` panel `ferret-agenda-line`: the agenda chip above the composer ("Agenda · 5 need you · 1 new
 * answer") for the ferret whose chat this is (the slot's `subject`). It is one button and a way in: a tap opens this ferret's LIST upward
 * out of it, over the messages (`features/agenda/agenda-drawer.tsx`), and it counts the rows it hands that list. The agenda exists only while the ferret works in agenda mode (`GET /v1/ferrets/:ferretId/agenda-mode`):
 * with it off, or with nothing waiting, the panel draws nothing.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import { harnessCardShowsAsk } from '@ferretry/core-asks/contract/v2';
import { ChevronUp } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { AgendaDrawer } from '../features/agenda/agenda-drawer.tsx';
import { useAskList } from '../hooks/use-ask-list.ts';
import { readSessionAgenda } from '../lib/agenda-api.ts';
import { useAgendaOverlay } from '../lib/use-agenda-overlay.ts';
import type { AgendaRuntime } from '../lib/agenda-runtime.ts';
import { ferretQuery } from '../lib/ask-find.ts';
import { chatLineMode } from '../lib/chat-line-mode.ts';
import { chipCount } from '../lib/chip-count.ts';
import { groupAsks } from '../lib/group-asks.ts';
import { useHarnessPromptCards } from '../shell.ts';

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
  const { open: openAgenda } = useAgendaOverlay();
  const [open, setOpen] = useState(false);
  const sheet = useId();
  const close = useCallback(() => setOpen(false), []);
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
  const rows = list.rows.filter(
    row => !harnessCardShowsAsk({ kind: row.harnessPromptKind, id: row.harnessPromptId }, cards),
  );
  const groups = groupAsks(rows);
  const drawn = modeRead === true && !list.held && groups.length > 0;
  // The chip went (the last item is done): its list goes with it, and does not spring open when another item comes.
  useEffect(() => {
    if (!drawn) setOpen(false);
  }, [drawn]);
  if (!drawn) return null;
  const cut = typeof list.next === 'string';
  const count = chipCount(groups, cut);
  return (
    <>
      {open ? (
        <AgendaDrawer
          count={count}
          groups={groups}
          id={sheet}
          onAll={
            cut
              ? () => {
                  close();
                  openAgenda({ daemon });
                }
              : undefined
          }
          onClose={close}
          onOpen={(row, board) => {
            // The list closes behind the item: Back from it is the chat, and no list stands open under it.
            close();
            openAgenda({ daemon, ferret: board, ask: row.id, alone: true });
          }}
          runtime={runtime}
        />
      ) : null}
      <div className="fy-agenda-chip-row">
        <button
          aria-controls={open ? sheet : undefined}
          aria-expanded={open}
          aria-haspopup="dialog"
          // Whole: with what rests, which the chip does not draw.
          aria-label={`Agenda: ${count.parts.map(part => part.text).join(', ')}`}
          className="fy-agenda-chip"
          data-agenda-line=""
          data-tone={count.tone}
          onClick={event => {
            // Safari does not focus a pressed button; the list gives the focus back to whatever had it.
            event.currentTarget.focus();
            setOpen(!open);
          }}
          type="button"
        >
          <span aria-hidden="true" className="fy-agenda-chip__dot" />
          <span className="fy-agenda-chip__name">Agenda</span>
          {count.shown.map(part => (
            <span className="fy-agenda-chip__part" data-part={part.id} key={part.id}>
              {' · '}
              <b>{part.number}</b>
              <span className="fy-agenda-chip__words">{part.text.slice(part.number.length)}</span>
            </span>
          ))}
          <ChevronUp aria-hidden="true" className="fy-agenda-chip__open" size={16} />
        </button>
      </div>
    </>
  );
}

export function createAgendaLinePanel(runtime: AgendaRuntime) {
  return function AgendaLinePanel({ subject }: PanelProps) {
    if (subject === undefined || subject === '') return null;
    // A list left open belongs to that ferret: another chat starts closed.
    return <AgendaLine key={subject} ferret={subject} runtime={runtime} />;
  };
}
