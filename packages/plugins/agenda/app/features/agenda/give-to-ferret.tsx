/**
 * AN ITEM WITH NO FERRET reaches nobody with its answer: the owner gives it to one here, and from then on it is that ferret's. The ferrets that run stand
 * first, the stopped ones after them; each by its name and what it works on.
 */
import { useState, useSyncExternalStore } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { agendaCall } from '../../lib/agenda-call.ts';
import { SESSION_AGENDA_ACT } from '../../lib/agenda-wire.ts';
import type { FerretName } from '../../lib/ferret-names.ts';
import { SelectBox } from '../../shell.ts';

const LABEL = 'Give it to a ferret';

/** The ferrets to pick from, those that run first; the order of the list otherwise. */
export const givable = (names: ReadonlyMap<string, FerretName>) =>
  [...names]
    .sort(([, a], [, b]) => Number(a.status === 'stopped') - Number(b.status === 'stopped'))
    .map(([value, { callsign, task, status }]) => {
      const hint = [task, status === 'stopped' ? 'stopped' : undefined].filter(each => each !== undefined).join(' · ');
      return { value, label: callsign, ...(hint === '' ? {} : { hint }) };
    });

export function GiveToFerret({
  runtime,
  id,
  onGiven,
}: {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  /** It has its ferret now: the page reads it again. */
  readonly onGiven: () => void;
}) {
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  const [giving, setGiving] = useState('');
  const [refused, setRefused] = useState<string>();
  const give = async (ferretId: string): Promise<void> => {
    setGiving(ferretId);
    setRefused(undefined);
    try {
      await agendaCall(runtime.client, SESSION_AGENDA_ACT, {
        params: { ferretId },
        body: { action: 'give', id },
        headers: { 'x-fy-request-id': crypto.randomUUID() },
      });
      onGiven();
    } catch (error) {
      setRefused(error instanceof Error ? error.message : String(error));
      setGiving('');
    }
  };
  return (
    <span className="fy-ask-give" data-ask-give="">
      <SelectBox
        disabled={giving !== ''}
        label={LABEL}
        onChange={ferret => void give(ferret)}
        options={givable(names)}
        placeholder={LABEL}
        value={giving}
      />
      {refused === undefined ? null : <span role="alert">{refused}</span>}
    </span>
  );
}
