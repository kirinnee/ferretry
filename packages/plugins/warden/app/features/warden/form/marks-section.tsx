/**
 * "May move by itself": one switch per login, by name. The Warden moves a ferret between two logins by itself only when
 * BOTH are on, and each is until you turn it off; any other move it asks you first. The marks are saved with the rest of the form: one Save, one passkey.
 * Nothing here is switched on for the person: the switches start as they are on the machine.
 */

import type { LoginMark } from '../../../lib/login-marks.ts';
import { Rows, Section, Switch } from './fields.tsx';

export function MarksSection({
  marks,
  on,
  hint,
  onChange,
}: {
  readonly marks: readonly LoginMark[];
  readonly on: ReadonlySet<string>;
  readonly hint?: string;
  readonly onChange: (id: string, next: boolean) => void;
}) {
  if (marks.length === 0) return null;
  return (
    <Section
      title="Logins ferrets may move between by themselves"
      note="A ferret moves between two logins by itself only when both are on here, and every login is until you turn it off. For any other move the Warden asks you first. Saved together with the rest of this page."
    >
      <Rows>
        {marks.map(login => (
          <div key={login.id} className="flex min-w-0 items-center justify-between gap-3" data-warden-mark={login.id}>
            <span className="fy-wf-check__label min-w-0 font-semibold">{login.label}</span>
            <Switch
              on={on.has(login.id)}
              label={`${login.label} may move ferrets by itself`}
              shownLabel={on.has(login.id) ? 'On' : 'Off'}
              onToggle={next => onChange(login.id, next)}
            />
          </div>
        ))}
      </Rows>
      {hint === undefined ? null : (
        <p className="fy-wf-note" data-warden-marks-hint="">
          {hint}
        </p>
      )}
    </Section>
  );
}
