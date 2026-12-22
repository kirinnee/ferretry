/**
 * A section of the System page that starts CLOSED with one line that already says the main thing, and remembers on this device
 * whether it was opened (one key per section, the app's own device preference). A native `details`: the keyboard, the spoken
 * state and the touch size are the browser's. A problem is never hidden by closing: the line carries it, in the problem colour AND a
 * word. One small component of its own, so a shared one can replace it later.
 */
import { devicePreference } from '@ferretry/app';
import type { ReactNode } from 'react';
import type { SectionLine } from './system-model.ts';

const PREFERENCES = new Map<string, ReturnType<typeof devicePreference<'open' | 'closed'>>>();

/** The remembered state of one section, keyed by its id (per section, per device: never per computer). */
const preferenceOf = (id: string) => {
  const kept = PREFERENCES.get(id);
  if (kept !== undefined) return kept;
  const made = devicePreference<'open' | 'closed'>(`ferretry:system-section:${id}`, ['open', 'closed'], 'closed');
  PREFERENCES.set(id, made);
  return made;
};

export function ClosedSection({
  id,
  title,
  line,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly line: SectionLine;
  readonly children: ReactNode;
}) {
  const preference = preferenceOf(id);
  const state = preference.use();
  return (
    <details
      className="sy-sec"
      data-section={id}
      onToggle={event => {
        const next = event.currentTarget.open ? 'open' : 'closed';
        if (next !== preference.read()) preference.write(next);
      }}
      open={state === 'open'}
    >
      <summary>
        <span className="sy-sum-title">{title}</span>
        <span className="sy-sum-line">: {line.says}</span>
        {line.problem === undefined ? null : (
          <span className="sy-sum-problem" data-problem="">
            {line.problem}
          </span>
        )}
      </summary>
      <div className="sy-sec-body">{children}</div>
    </details>
  );
}

/** A section with nothing to open: the same line, no summary to press. */
export function PlainSection({ title, says }: { readonly title: string; readonly says: string }) {
  return (
    <p className="sy-sec sy-plain" data-section-plain={title}>
      {says}
    </p>
  );
}
