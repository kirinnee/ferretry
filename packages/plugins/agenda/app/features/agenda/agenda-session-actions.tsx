/**
 * AGENDA MODE FOR ONE FERRET: the "Agenda mode" switch; what it did is the page's own line (`pageLines`)
 * (docs/agenda.md). Today it was one row of the shell's ferret Actions menu; that registry is gone, and a plugin draws its
 * own control in the ferret's toolbar (`ferret.toolbar`, as Lessons draws "Passive lessons"), so this is that control.
 *
 * Off, the ferret answers in its chat and makes no new item. It holds from the next message on, with no restart; the daemon's own `note`
 * says so, and that line shows it. What stands open stays.
 *
 * The state is Agenda's own (`GET /v1/ferrets/:ferretId/agenda-mode`), read when the switch is drawn. Once switched, the
 * answer the daemon gave is what the switch shows, so it never flips back under the reader. A first reading that failed says so and
 * can be asked for again.
 */

import { daemonOfClient, keptFirst, useAhead } from '@ferretry/app';
import { ActionButton, pageLines } from '@ferretry/app/ui';
import { ListTodo } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ModePressed, pressMode } from '@ferretry/plugin-conversation/contract';
import type { AgendaCall } from '../../lib/agenda-call.ts';
import { patchSessionAgenda, readSessionAgenda } from '../../lib/agenda-api.ts';

export interface AgendaSessionActions {
  /** Whether one ferret is told to keep an agenda; `undefined` until it was read. */
  readonly onFor: (ferret: string) => boolean | undefined;
  /** Reads one ferret's switch, what this device keeps of it first; what a press here was answered wins over both. */
  readonly read: (ferret: string) => Promise<void>;
  /** Switches one ferret, and answers what is true after it; the page's line says it only when it was switched. */
  readonly toggle: (ferret: string, next: boolean) => Promise<ModePressed>;
  /**
   * Switches one ferret from a control with no place of its own to report in (a header mark): a refusal is said in
   * the same page line as the answer.
   */
  readonly tap: (ferret: string, next: boolean) => Promise<void>;
}

export function useAgendaSessionActions({ client }: { readonly client: AgendaCall }): AgendaSessionActions {
  const daemon = daemonOfClient(client);
  const [answered, setAnswered] = useState<ReadonlyMap<string, boolean>>(new Map());

  const onFor = useCallback((ferret: string) => answered.get(ferret), [answered]);

  const pressedHere = useRef(new Set<string>());
  const ahead = useAhead();
  const read = useCallback(
    async (ferret: string) => {
      const show = ({ enabled }: { readonly enabled: boolean }): void => {
        if (!pressedHere.current.has(ferret))
          setAnswered(current => (current.get(ferret) === enabled ? current : new Map(current).set(ferret, enabled)));
      };
      show(await keptFirst(client, from => readSessionAgenda(from, ferret), show, { ahead }));
    },
    [client, ahead],
  );

  const toggle = useCallback(
    async (ferret: string, next: boolean) => {
      const about = { daemon, ferret, act: 'agenda-mode' };
      pageLines.drop(about);
      const pressed = await pressMode('Agenda mode', next, {
        write: () => patchSessionAgenda(client, ferret, next),
        read: () => readSessionAgenda(client, ferret),
      });
      const { enabled, kind, says } = pressed;
      if (enabled !== undefined) {
        pressedHere.current.add(ferret);
        setAnswered(current => new Map(current).set(ferret, enabled));
      }
      if (kind === 'switched') pageLines.say(about, { kind: 'answer', says: `: ${says}` });
      return pressed;
    },
    [client, daemon],
  );

  const tap = useCallback(
    async (ferret: string, next: boolean) => {
      const { kind, says } = await toggle(ferret, next);
      if (kind === 'switched') return;
      // The line begins with the ferret's name: "Zoe’s Agenda mode was not switched", "Zoe: It is not sure whether".
      const line = kind === 'refused' ? `’s ${says}` : `: ${says}`;
      pageLines.say({ daemon, ferret, act: 'agenda-mode' }, { kind: 'refused', says: line });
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
  const [failed, setFailed] = useState(false);
  const look = useCallback(async () => {
    if (canControl) await read(ferret).catch(() => setFailed(true));
  }, [canControl, ferret, read]);
  useEffect(() => {
    setFailed(false);
    void look();
  }, [look]);
  if (!canControl) return null;
  const on = onFor(ferret);
  const known = on !== undefined;
  const flip = (next: boolean): void => {
    if (onFailure === undefined) {
      void tap(ferret, next);
      return;
    }
    void toggle(ferret, next).then(({ kind, says }) => {
      if (kind !== 'switched') onFailure(says);
    });
  };
  const row = (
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
      <span className="text-meta text-muted">{known ? (on ? 'On' : 'Off') : failed ? 'Could not read it' : ''}</span>
    </label>
  );
  if (known || !failed) return row;
  return (
    <div>
      {row}
      <ActionButton className="min-h-[44px]" onAction={look}>
        Try again
      </ActionButton>
    </div>
  );
}
