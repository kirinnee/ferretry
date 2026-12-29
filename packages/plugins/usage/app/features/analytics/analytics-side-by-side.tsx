/**
 * SIDE BY SIDE (Cool only): up to three models or runtimes on four measures, each PER SESSION.
 *
 * A radar's area means nothing, so every value is written in the table under it and every axis states its own edge.
 * Each figure is averaged ONLY over the sessions that have it; a group with none for a measure has `null` there, said in
 * words and never drawn as 0. Each axis ends at the largest value among ALL the groups offered for picking, so the shapes
 * do not change size when a pick changes.
 */

import { RadarChart, type RadarAxis, type RadarItem, vizTone } from '@ferretry/app/ui';
import { useState } from 'react';
import { Segmented } from '../../shell/segmented.tsx';
import {
  figureSign,
  formatDollars,
  formatDuration,
  formatTokens,
  type OverviewGroup,
  type OverviewMetric,
  type OverviewRow,
  type OverviewTotals,
  overviewGroups,
  tokenTotal,
} from './analytics-overview.ts';

const SPLITS = ['model', 'runtime'] as const;
type Split = (typeof SPLITS)[number];
const SPLIT_WORDS: Readonly<Record<Split, string>> = { model: 'Model', runtime: 'Runtime' };
const MAX_PICKED = 3;

interface Measure {
  readonly key: OverviewMetric;
  readonly label: string;
  /** What a session with no figure is called. */
  readonly unknownWord: string;
  /** The sessions that have a figure, and their total in display units. */
  readonly known: (totals: OverviewTotals) => { readonly sessions: number; readonly sum: number };
  readonly text: (value: number) => string;
}

const MEASURES: readonly Measure[] = [
  {
    key: 'cost',
    label: 'Cost',
    unknownWord: 'no list price',
    known: totals => ({ sessions: totals.sessions - totals.unpriced, sum: totals.costMicros / 1_000_000 }),
    text: formatDollars,
  },
  {
    key: 'tokens',
    label: 'Tokens',
    unknownWord: 'not counted',
    known: totals => ({ sessions: totals.sessions - totals.tokensUnknown, sum: tokenTotal(totals.tokens) }),
    text: formatTokens,
  },
  {
    key: 'turns',
    label: 'Turns',
    unknownWord: 'not counted',
    known: totals => ({ sessions: totals.sessions - totals.turnsUnknown, sum: totals.turns }),
    // One decimal: 1.3 and 0.6 turns a session would both print as "1".
    text: value => value.toLocaleString('en-US', { maximumFractionDigits: 1 }),
  },
  {
    key: 'active',
    label: 'Active time',
    unknownWord: 'not timed',
    known: totals => ({ sessions: totals.sessions - totals.activeUnknown, sum: totals.activeMs / 1000 }),
    text: formatDuration,
  },
];

/** One group's average per session of a measure, over the sessions that have it; `null` when none does. */
const perSession = (totals: OverviewTotals, measure: Pick<Measure, 'known'>): number | null => {
  const { sessions, sum } = measure.known(totals);
  return sessions > 0 ? sum / sessions : null;
};

/** The first groups by cost (the list arrives dearest first), up to the most that fit in one radar. */
const dearest = (groups: readonly OverviewGroup[]): readonly string[] =>
  groups.slice(0, MAX_PICKED).map(group => group.key);

export function SideBySide({ rows }: { readonly rows: readonly OverviewRow[] }) {
  const [split, setSplit] = useState<Split>('model');
  const [picks, setPicks] = useState<Readonly<Record<Split, readonly string[] | null>>>({
    model: null,
    runtime: null,
  });
  const [hover, setHover] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const groupsOf = (which: Split): readonly OverviewGroup[] => overviewGroups(rows, which, 'cost');
  const offered = SPLITS.filter(which => groupsOf(which).length >= 2);
  const active = offered.includes(split) ? split : offered[0];
  if (active === undefined) return null;
  const groups = groupsOf(active);
  const listed = new Set(groups.map(group => group.key));
  const chosen = (picks[active] ?? dearest(groups)).filter(key => listed.has(key));
  const axes: RadarAxis[] = MEASURES.map(measure => {
    const averages = groups.flatMap(group => perSession(group.totals, measure) ?? []);
    const max = Math.max(0, ...averages);
    return {
      key: measure.key,
      label: measure.label,
      max,
      maxText: averages.length > 0 ? measure.text(max) : 'none known',
    };
  });
  const items: RadarItem[] = chosen.flatMap((key, place) => {
    const group = groups.find(other => other.key === key);
    if (group === undefined) return [];
    return [
      {
        key,
        label: key,
        tone: vizTone(place),
        values: MEASURES.map(measure => perSession(group.totals, measure)),
        texts: MEASURES.map(measure => {
          const value = perSession(group.totals, measure);
          if (value === null) return measure.unknownWord;
          const { sessions } = measure.known(group.totals);
          const amount = `${figureSign(group.totals, measure.key)}${measure.text(value)}`;
          return sessions < group.totals.sessions
            ? `${amount} · ${String(sessions)} of ${String(group.totals.sessions)}`
            : amount;
        }),
      },
    ];
  });
  const toggle = (key: string): void => {
    const next = chosen.includes(key) ? chosen.filter(other => other !== key) : [...chosen, key];
    setRefused(next.length > MAX_PICKED);
    if (next.length <= MAX_PICKED) setPicks(previous => ({ ...previous, [active]: next }));
  };
  const word = SPLIT_WORDS[active].toLowerCase();
  return (
    <section
      aria-labelledby="analytics-side-by-side"
      className="kt-panel grid min-w-0 content-start gap-sm px-md py-md"
      data-analytics-side-by-side=""
    >
      <div className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm">
        <h4 id="analytics-side-by-side" className="m-0 text-cell font-semibold text-fg">
          Side by side
        </h4>
        <div className="w-44">
          <Segmented<Split>
            label="Compare"
            name="analytics-side-split"
            options={SPLITS.map(which => ({
              id: which,
              label: SPLIT_WORDS[which],
              disabled: !offered.includes(which),
            }))}
            value={active}
            onChoose={next => {
              setSplit(next);
              setRefused(false);
            }}
          />
        </div>
      </div>
      <p className="m-0 text-meta text-muted">Pick up to {MAX_PICKED} to compare:</p>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset brings borders and padding the chip row does not want */}
      <div
        className="flex max-h-[7.25rem] flex-wrap gap-sm overflow-y-auto [@media(pointer:coarse)]:max-h-[9.25rem]"
        role="group"
        aria-label={`${SPLIT_WORDS[active]}s to compare`}
      >
        {groups.map(group => (
          <button
            aria-pressed={chosen.includes(group.key)}
            className={`inline-flex min-h-[32px] items-center gap-xs rounded-control border px-2 text-meta text-fg focus-visible:outline-focus focus-visible:outline-offset-focus [@media(pointer:coarse)]:min-h-[44px] ${chosen.includes(group.key) ? 'border-border-strong bg-surface-2' : 'border-border'}`}
            data-side-pick={group.key}
            key={group.key}
            onBlur={() => setHover(null)}
            onClick={() => toggle(group.key)}
            onFocus={() => setHover(group.key)}
            onPointerEnter={() => setHover(group.key)}
            onPointerLeave={() => setHover(null)}
            type="button"
          >
            {chosen.includes(group.key) ? (
              <span
                aria-hidden="true"
                className="inline-block size-2 rounded-xs"
                style={{ background: vizTone(chosen.indexOf(group.key)) }}
              />
            ) : null}
            {group.key}
          </button>
        ))}
      </div>
      {refused ? (
        <p className="m-0 text-meta text-warn" role="status">
          Only {MAX_PICKED} can be compared at once: unpick one first.
        </p>
      ) : null}
      {items.length >= 2 ? (
        <RadarChart
          axes={axes}
          hideNames
          hideTitle
          items={items}
          lit={hover !== null && chosen.includes(hover) ? hover : null}
          note={`Each measure is per session, averaged only over the sessions that have it (the table says when that is fewer). Each axis ends at the largest of all ${String(groups.length)} ${word}s listed. Sessions: ${items
            .map(item => `${item.label} ${String(groups.find(group => group.key === item.key)?.totals.sessions ?? 0)}`)
            .join(', ')}.`}
          title={`${SPLIT_WORDS[active]}s side by side, per session`}
        />
      ) : (
        <p className="m-0 text-meta text-muted">Pick at least two {word}s to set them side by side.</p>
      )}
    </section>
  );
}
