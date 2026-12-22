/**
 * THE FILTERS of the flame chart: a tick per kind of action and per command word. Idle and "nothing recorded" start
 * unticked. A tick says how long that kind took, so what is left out can be weighed before it is left out. The same state drives
 * both pictures, so a kind left out of one is left out of the other.
 */
import { useId, useState } from 'react';
import { formatDuration } from './format.ts';
import { commandWord, KIND_TONE, KIND_WORD } from './time-model.ts';
import { FILTER_KINDS, isLeftOut, type Filters, withCommand, withKind } from './flame-model.ts';
import type { TimeKind } from '../../../contract/index.ts';

export function FlameFilters({
  left,
  onChange,
  kindMs,
  commands,
  commandMs,
  atLeast,
  shortMayHold,
}: {
  readonly left: Filters;
  readonly onChange: (next: Filters) => void;
  /** Time by kind over the same part of the timeline as the picture; a kind with none is not listed. */
  readonly kindMs: ReadonlyMap<TimeKind, number>;
  /** The command words that appear, and their time. */
  readonly commands: readonly string[];
  readonly commandMs: ReadonlyMap<string, number>;
  /** The command words whose time is a floor (their kind has an "other" cell). */
  readonly atLeast?: ReadonlySet<string>;
  /** Short or unnamed stretches exist in the picture (an "other" cell, a folded span): a command left out may still be partly in them. */
  readonly shortMayHold?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const out = left.kinds.size + left.commands.size;
  // A kind with no time is not offered: there is nothing to leave out of it.
  const kinds = FILTER_KINDS.filter(kind => (kindMs.get(kind) ?? 0) > 0);
  return (
    <div className="fy-fl-filter" data-flame-filter="">
      <button
        aria-controls={open ? panel : undefined}
        aria-expanded={open}
        className="tm-btn fy-fl-filter-button"
        data-flame-filter-button=""
        onClick={() => setOpen(!open)}
        type="button"
      >
        {out === 0 ? 'Filter' : `Filter, ${String(out)} left out`}
      </button>
      {open ? (
        <Ticks
          atLeast={atLeast ?? new Set<string>()}
          commandMs={commandMs}
          commands={commands}
          id={panel}
          note={shortMayHold === true && left.commands.size > 0}
          onReset={
            left.kinds.size + left.commands.size === 0
              ? undefined
              : () => onChange({ kinds: new Set(), commands: new Set() })
          }
          kindMs={kindMs}
          kinds={kinds}
          left={left}
          onChange={onChange}
        />
      ) : null}
    </div>
  );
}

function Ticks({
  id,
  left,
  onChange,
  kinds,
  kindMs,
  commands,
  commandMs,
  atLeast,
  note,
  onReset,
}: {
  readonly onReset: (() => void) | undefined;
  readonly atLeast: ReadonlySet<string>;
  readonly note: boolean;
  readonly id: string;
  readonly left: Filters;
  readonly onChange: (next: Filters) => void;
  readonly kinds: readonly TimeKind[];
  readonly kindMs: ReadonlyMap<TimeKind, number>;
  readonly commands: readonly string[];
  readonly commandMs: ReadonlyMap<string, number>;
}) {
  return (
    <fieldset id={id} className="fy-fl-filters" data-flame-filters="">
      <legend>Show these kinds of time</legend>
      <ul>
        {kinds.map(kind => (
          <li key={kind}>
            <label>
              <input
                checked={!left.kinds.has(kind)}
                data-flame-kind={kind}
                onChange={event => onChange(withKind(left, kind, event.currentTarget.checked))}
                type="checkbox"
              />
              <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: KIND_TONE[kind] }} />
              <span>{KIND_WORD[kind]}</span>
              <span className="tm-mut">{formatDuration(kindMs.get(kind) ?? 0)}</span>
            </label>
          </li>
        ))}
      </ul>
      {onReset === undefined ? null : (
        <button className="tm-btn" data-flame-reset="" onClick={onReset} type="button">
          Show everything
        </button>
      )}
      {commands.length === 0 && left.commands.size === 0 ? null : (
        <>
          <p className="tm-cap">Commands</p>
          <ul>
            {/* a command that is off but is not in this part of the time still has its tick, or there would be no way to put it back */}
            {[...new Set([...commands, ...left.commands])].map(command => (
              <li key={command}>
                <label>
                  <input
                    checked={!left.commands.has(command)}
                    data-flame-command={command}
                    onChange={event => onChange(withCommand(left, command, event.currentTarget.checked))}
                    type="checkbox"
                  />
                  <span>{commandWord(command)}</span>
                  {commandMs.has(command) ? (
                    <span className="tm-mut">
                      {atLeast.has(command) ? 'at least ' : ''}
                      {formatDuration(commandMs.get(command) ?? 0)}
                    </span>
                  ) : null}
                </label>
              </li>
            ))}
          </ul>
          {note ? (
            <p className="tm-cap" data-flame-command-note="">
              Short or unnamed stretches may still hold some of it.
            </p>
          ) : null}
        </>
      )}
    </fieldset>
  );
}

/** Whether anything is left out right now (the filter's own summary line). */
export const anyLeftOut = (left: Filters): boolean => left.kinds.size > 0 || left.commands.size > 0;

export { isLeftOut };
