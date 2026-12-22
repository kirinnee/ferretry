import type { TimeAnalysis } from '../../../contract/index.ts';
import { formatDuration } from './format.ts';
import { kindTotals, type LeftOut, withKindLeftOut } from './left-out.ts';
import { KIND_TONE, KIND_WORD } from './time-model.ts';

/**
 * A TICK PER KIND OF TIME: the kinds this ferret spent time on, each counted or left out. A kind left out has no row in "Where it
 * went", no share and no words in the sentence over the page; the timeline draws it dimmed. Only kinds with time are listed.
 */
export function KindFilter({
  analysis,
  leftOut,
  onChange,
}: {
  readonly analysis: Pick<TimeAnalysis, 'totals'>;
  readonly leftOut: LeftOut;
  readonly onChange: (next: LeftOut) => void;
}) {
  const kinds = [...kindTotals(analysis)].filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1]);
  if (kinds.length === 0) return null;
  return (
    <fieldset className="m-0 mb-2 min-w-0 border-0 p-0" data-time-kinds="">
      <legend className="tm-cap p-0">Count these kinds of time</legend>
      <div className="flex flex-wrap gap-x-md">
        {kinds.map(([kind, ms]) => (
          <label className="flex min-h-[44px] cursor-pointer items-center gap-sm" key={kind}>
            <input
              checked={!leftOut.has(kind)}
              className="size-4"
              data-time-kind={kind}
              onChange={event => onChange(withKindLeftOut(leftOut, kind, !event.target.checked))}
              type="checkbox"
            />
            <span aria-hidden="true" className="tm-sw" style={{ ['--c' as string]: KIND_TONE[kind] }} />
            <span>
              {KIND_WORD[kind]} <span className="tm-mut">{formatDuration(ms)}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
