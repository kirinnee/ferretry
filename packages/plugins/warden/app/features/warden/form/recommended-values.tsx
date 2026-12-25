/**
 * The button "Fill in the recommended values": a CLOSED list compiled into the program (`recommendedRows`), pressed by the
 * PERSON. It changes the draft on this page and nothing else: nothing is saved until Save. Each row says what the machine has
 * now and what it gets after Save, in plain words. It never raises a daily amount, never touches who may act alone or any
 * login's mark; Jev appears only when its key is stored, else one line says what is missing.
 */

import { useState } from 'react';
import type { WardenConfig } from '../../../wire.ts';
import { jevNeedsKeyLine, type RecommendedRow, recommendedRows, rowNowAndAfter } from '../warden-marks-model.ts';
import type { JevKeyStatus } from '../warden-settings-model.ts';
import { Section } from './fields.tsx';

export function RecommendedValues({
  value,
  saved,
  jevKey,
  onChange,
}: {
  readonly value: WardenConfig;
  /** What the machine has: the box below says "not saved yet" only while the page differs from this. */
  readonly saved: WardenConfig;
  readonly jevKey: JevKeyStatus;
  readonly onChange: (next: WardenConfig) => void;
}) {
  // What was filled in and the page as it was just before: both live here, so "Put back" undoes exactly those rows.
  const [pressed, setPressed] = useState<{
    readonly rows: readonly RecommendedRow[];
    readonly before: WardenConfig;
  } | null>(null);
  // Filled in AND not saved: a Save that landed, or a Discard, takes the box away without any signal.
  const filled =
    pressed !== null && pressed.rows.some(row => row.holds(value) && !row.holds(saved)) ? pressed : null;
  const rows = recommendedRows(value, jevKey);
  const needsKey = jevNeedsKeyLine(jevKey, value.layers.jev);
  return (
    <Section title="Recommended values">
      {filled === null ? (
        <>
          <p className="fy-wf-note" data-warden-recommended="">
            {rows.length === 0
              ? 'Every recommended value is already set.'
              : 'Fills in the form with the recommended values. Nothing is saved until you press Save.'}
          </p>
          {needsKey === undefined ? null : <p className="fy-wf-note">{needsKey}</p>}
          {rows.length === 0 ? null : (
            <button
              type="button"
              className="kt-btn mt-2 min-h-[44px]"
              onClick={() => {
                setPressed({ rows, before: value });
                onChange(rows.reduce((next, row) => row.apply(next), value));
              }}
            >
              Fill in the recommended values
            </button>
          )}
        </>
      ) : (
        <>
          <p className="fy-wf-note" data-warden-recommended-filled="">
            Filled in, not saved yet. Press Save to keep it.
          </p>
          <div className="fy-wf-rows">
            {filled.rows.map(row => (
              <div key={row.id} className="min-w-0" data-warden-recommended-row={row.id}>
                <span className="fy-wf-check__label font-semibold">{row.label}</span>
                <span className="fy-wf-note block">{`${rowNowAndAfter(row)} ${row.why}`}</span>
              </div>
            ))}
          </div>
          {needsKey === undefined ? null : <p className="fy-wf-note">{needsKey}</p>}
          <button
            type="button"
            className="kt-btn mt-2 min-h-[44px]"
            onClick={() => {
              onChange(filled.rows.reduce((next, row) => row.restore(next, filled.before), value));
              setPressed(null);
            }}
          >
            Put back
          </button>
        </>
      )}
    </Section>
  );
}
