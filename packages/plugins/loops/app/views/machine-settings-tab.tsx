/** SETTINGS › MACHINE › LOOPS: the machine's safety ceiling (read-only here) and the brake, "Halt all". */
import { Button } from '@ferretry/app/ui';
import { useMemo, useState } from 'react';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { useHeld } from '../lib/use-held.ts';
import { MACHINE_SETTING_DEFS, settingRows } from '../lib/vm-settings.ts';
import { dayStart, formatWhen, viewerZone } from '../lib/when.ts';
import { Failed, HeldNote, Loading } from './parts/parts.tsx';

export const MachineSettingsTab = ({
  runtime,
  now = Date.now,
}: {
  readonly runtime: LoopsRuntime;
  readonly now?: () => number;
}) => {
  const zone = useMemo(viewerZone, []);
  const start = useMemo(() => dayStart(now(), zone), [now, zone]);
  const ceiling = useHeld(
    'machine',
    () => runtime.loops.peekSettings('machine'),
    () => runtime.loops.settings('machine'),
  );
  const list = useHeld(
    start,
    () => runtime.loops.peekList(start),
    () => runtime.loops.list(start),
  );
  const [confirm, setConfirm] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [haltedNow, setHaltedNow] = useState<boolean | undefined>(undefined);
  if (ceiling.state.status === 'loading' || list.state.status === 'loading') return <Loading what="the limits" />;
  if (ceiling.state.status === 'error') return <Failed refusal={ceiling.state.refusal} retry={ceiling.reload} />;
  if (list.state.status === 'error') return <Failed refusal={list.state.refusal} retry={list.reload} />;
  const halted = haltedNow ?? list.state.value.halted !== null;
  const since =
    list.state.value.halted === null
      ? ''
      : ` since ${formatWhen(new Date(list.state.value.halted.at).toISOString(), now(), zone)}`;
  const rows = settingRows(MACHINE_SETTING_DEFS, ceiling.state.value.settings, ceiling.state.value.defaults);

  const pull = async (action: 'halt' | 'clear'): Promise<void> => {
    setProblem(undefined);
    const reply = await runtime.loops.halt(action, crypto.randomUUID());
    setConfirm(false);
    if (reply.ok) setHaltedNow(reply.value.halted !== null);
    else setProblem(reply.error.message);
  };

  return (
    <section className="fy-loops" aria-label="Loops on this machine">
      <h2>Loops on this machine</h2>
      <HeldNote held={ceiling.state.held} refusal={ceiling.state.refusal} />
      <p>
        The ceiling no project can pass. Change it with <code>fy loop settings machine</code>; a raise waits for your
        OK.
      </p>
      <ul className="fy-loops-list">
        {rows.map(row => (
          <li key={row.key} className="fy-loops-row">
            <span>{row.label}</span>
            <strong>{row.shown}</strong>
            <small>{row.defaultShown}</small>
          </li>
        ))}
      </ul>
      <p role="status">{halted ? `Every loop is halted${since}. Nothing new starts.` : 'Loops may start.'}</p>
      {problem === undefined ? null : (
        <p className="fy-loops-note" role="alert">
          {problem}
        </p>
      )}
      {halted ? (
        <Button variant="secondary" onClick={() => void pull('clear')}>
          Clear the halt
        </Button>
      ) : confirm ? (
        <Button variant="destructive" onClick={() => void pull('halt')}>
          Really halt every loop?
        </Button>
      ) : (
        <Button variant="destructive-quiet" onClick={() => setConfirm(true)}>
          Halt all
        </Button>
      )}
    </section>
  );
};
