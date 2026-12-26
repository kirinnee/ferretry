/**
 * AGENDA MODE FOR ONE FERRET: the "Agenda mode" switch; what it did is the page's own line (`pageLines`)
 * (docs/agenda.md). Today it was one row of the shell's ferret Actions menu; that registry is gone, and a plugin draws its
 * own control in the ferret's toolbar (`ferret.toolbar`, as Lessons draws "Passive lessons"), so this is that control.
 *
 * Off, the ferret answers in its chat and makes no new item. It holds from the next message on, with no restart; the daemon's own `note`
 * says so, and that line shows it. What stands open stays.
 *
 * The state is Agenda's own (`GET /v1/ferrets/:ferretId/agenda-mode`), read when the switch is drawn. Once switched, the
 * answer the daemon gave is what the switch shows, so it never flips back under the reader.
 */

import { daemonOfClient } from '@ferretry/app';
import { pageLines } from '@ferretry/app/ui';
import { ListTodo } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AgendaCall } from '../../lib/agenda-call.ts';
import { patchSessionAgenda, readSessionAgenda } from '../../lib/agenda-api.ts';

export interface AgendaSessionActions {
  /** Whether one ferret is told to keep an agenda; `undefined` until it was read. */
  readonly onFor: (ferret: string) => boolean | undefined;
  /** Reads one ferret's switch (once; an answer already given wins). */
  readonly read: (ferret: string) => Promise<void>;
  /** Switches one ferret; a refusal throws. */
  readonly toggle: (ferret: string, next: boolean) => Promise<void>;
  /**
   * Switches one ferret from a control with no place of its own to report in (a header mark): a refusal is said in
   * the same page line as the answer.
   */
  readonly tap: (ferret: string, next: boolean) => Promise<void>;
}

const why = (reason: unknown): string => (reason instanceof Error ? reason.message : String(reason));

export function useAgendaSessionActions({ client }: { readonly client: AgendaCall }): AgendaSessionActions {
  const daemon = daemonOfClient(client);
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map());

  const onFor = useCallback((ferret: string) => answered.get(ferret), [answered]);

  const read = useCallback(
    async (ferret: string) => {
      const mode = await readSessionAgenda(client, ferret);
      setAnswered(current => (current.has(ferret) ? current : new Map(current).set(ferret, mode.enabled)));
    },
    [client],
  );

  const toggle = useCallback(
    async (ferret: string, next: boolean) => {
      const about = { daemon, ferret, act: 'agenda-mode' };
      pageLines.drop(about);
      const result = await patchSessionAgenda(client, ferret, next);
      setAnswered(current => new Map(current).set(ferret, result.enabled));
      pageLines.say(about, { kind: 'answer', says: `: ${result.note}` });
    },
    [client, daemon],
  );

  const tap = useCallback(
    async (ferret: string, next: boolean) => {
      try {
        await toggle(ferret, next);
      } catch (reason) {
        pageLines.say(
          { daemon, ferret, act: 'agenda-mode' },
          { kind: 'refused', says: `’s Agenda mode was not switched: ${why(reason)}` },
        );
      }
    },
    [toggle, daemon],
  );

  return { onFor, read, toggle, tap };
}

/**
 * The "Agenda mode" switch for one ferret, for its toolbar. Nothing is offered to a reader who cannot control the
 * ferret; a refusal is handed to `onFailure` (the toolbar's own failure line), or said on the page's line without one.
 */
export function AgendaModeSwitch({
  actions,
  ferret,
  canControl,
  onFailure,
}: {
  readonly actions: AgendaSessionActions;
  readonly ferret: string;
  readonly canControl: boolean;
  readonly onFailure?: (sentence: string) => void;
}) {
  const { read, onFor, toggle, tap } = actions;
  useEffect(() => {
    if (canControl) read(ferret).catch(() => undefined);
  }, [canControl, ferret, read]);
  if (!canControl) return null;
  const on = onFor(ferret);
  const known = on !== undefined;
  const flip = (next: boolean): void => {
    if (onFailure === undefined) {
      void tap(ferret, next);
      return;
    }
    toggle(ferret, next).catch((reason: unknown) => onFailure(`Agenda mode was not switched: ${why(reason)}`));
  };
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui" data-session-action-item="agenda">
      <input
        type="checkbox"
        role="switch"
        aria-checked={on === true}
        checked={on === true}
        disabled={!known}
        onChange={event => flip(event.target.checked)}
      />
      <ListTodo size={15} aria-hidden="true" />
      Agenda
      <span className="text-meta text-muted">
        {known ? (on ? 'On: answers and questions go on the agenda' : 'Off: this ferret answers in its chat') : ''}
      </span>
    </label>
  );
}
