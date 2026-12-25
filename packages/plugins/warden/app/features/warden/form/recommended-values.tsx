/**
 * The button "Fill in the recommended values": a CLOSED list compiled into the program (`recommendedRows`), pressed by the
 * PERSON. It changes the draft on this page and nothing else: nothing is saved until Save, and "Put back" undoes it. Each row
 * shows the value now beside the value it gets, in plain words. It never raises a daily amount, never touches who may act
 * alone or any login's mark; Jev appears only when its key is stored, else one line says it needs a key from the owner.
 */

import { useState } from 'react';
import type { WardenConfig } from '../../../wire.ts';
import { jevNeedsKeyLine, type RecommendedRow, recommendedRows } from '../warden-marks-model.ts';
import type { JevKeyStatus } from '../warden-settings-model.ts';
import { Section } from './fields.tsx';

export function RecommendedValues({
  value,
  jevKey,
  onChange,
}: {
  readonly value: WardenConfig;
  readonly jevKey: JevKeyStatus;
  readonly onChange: (next: WardenConfig) => void;
}) {
  // What was filled in and the page as it was just before: both live here, so "Put back" is exact and the list keeps its old values.
  const [filled, setFilled] = useState<{ readonly rows: readonly RecommendedRow[]; readonly before: WardenConfig } | null>(
    null,
  );
  const rows = recommendedRows(value, jevKey);
  const needsKey = jevNeedsKeyLine(jevKey);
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
                setFilled({ rows, before: value });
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
                <span className="fy-wf-note block">
                  {`Was: ${row.was}. Now: ${row.becomes}. ${row.why}`}
                </span>
              </div>
            ))}
          </div>
          {needsKey === undefined ? null : <p className="fy-wf-note">{needsKey}</p>}
          <button
            type="button"
            className="kt-btn mt-2 min-h-[44px]"
            onClick={() => {
              onChange(filled.before);
              setFilled(null);
            }}
          >
            Put back
          </button>
        </>
      )}
    </Section>
  );
}
