import {
  type RadarAxis,
  LinkGraph,
  type LinkGraphLink,
  type LinkGraphNode,
  RadarChart,
  vizTone,
} from '@ferretry/app/ui';
import { useState } from 'react';
import type { ContextAnalysis, ContextSubFerret } from '../../../contract/index.ts';
import { estimate, tokensText, usdText } from './format.ts';
import { colourOfFerret } from './growth-chart.tsx';

type FerretId = ContextSubFerret['ferret'];
const MAX_PICKED = 3;
/** A shape needs this many known measures before it says anything. */
const MIN_KNOWN = 3;

/** The radar's measures: how to read one from a row and how to write it (`null` = not known, never drawn as 0). */
const MEASURES: readonly {
  key: string;
  label: string;
  read: (row: ContextSubFerret) => number | null;
  text: (value: number) => string;
  missing: string;
}[] = [
  { key: 'turns', label: 'Turns', read: row => row.turns, text: String, missing: '' },
  { key: 'cost', label: 'Cost', read: row => row.costUsdMicros, text: usdText, missing: 'no list price' },
  { key: 'peak', label: 'Peak context', read: row => row.peak, text: tokensText, missing: 'not known' },
  { key: 'brief', label: 'Brief ↓', read: row => row.brief?.tokens ?? null, text: estimate, missing: 'not recorded' },
  { key: 'result', label: 'Result ↑', read: row => row.result?.tokens ?? null, text: estimate, missing: 'none yet' },
];

/** The first three by cost, dearest first; an unpriced one comes after every priced one. */
const costliest = (rows: readonly ContextSubFerret[]): readonly FerretId[] =>
  [...rows]
    .sort((a, b) => (b.costUsdMicros ?? -1) - (a.costUsdMicros ?? -1))
    .slice(0, MAX_PICKED)
    .map(row => row.ferret);

/** Who started whom (area = cost), and up to three picked sub-ferrets side by side. */
export function SubFerretsCool({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { subFerrets, members } = analysis;
  const [picked, setPicked] = useState<readonly FerretId[] | null>(null);
  const [refused, setRefused] = useState(false);
  const [hover, setHover] = useState<FerretId | null>(null);
  const member = new Map(members.map(other => [other.id, other]));
  const listed = new Set<FerretId>(subFerrets.map(row => row.ferret));
  // Every listed sub-ferret with its whole line of ancestors: `members` names them all, even those the list left out.
  const lineage = new Map<FerretId, FerretId | undefined>(subFerrets.map(row => [row.ferret, row.parent]));
  for (const parent of [...lineage.values()]) {
    for (let at: FerretId | undefined = parent; at !== undefined && !lineage.has(at); at = member.get(at)?.parent) {
      lineage.set(at, member.get(at)?.parent);
    }
  }
  const nodes: LinkGraphNode[] = [...lineage.keys()].map(id => {
    const row = subFerrets.find(other => other.ferret === id);
    return row === undefined
      ? { id, label: member.get(id)?.name ?? id, value: null, text: 'no cost here' }
      : {
          id,
          label: row.name,
          value: row.costUsdMicros,
          text: row.costUsdMicros === null ? 'no list price' : usdText(row.costUsdMicros),
          tone: colourOfFerret(analysis, id),
        };
  });
  const links: LinkGraphLink[] = [...lineage].flatMap(([to, from]) => (from === undefined ? [] : [{ from, to }]));
  const chosen = (picked ?? costliest(subFerrets)).filter(id => listed.has(id));
  // A pick with a curve keeps the colour it has in the graph and the table; the others take the first colours left.
  const toneOf = new Map<string, string>();
  for (const id of chosen) {
    const own = analysis.growth.series.some(series => series.ferret === id) ? colourOfFerret(analysis, id) : undefined;
    if (own !== undefined) toneOf.set(id, own);
  }
  for (const id of chosen) {
    const taken = new Set(toneOf.values());
    if (!toneOf.has(id)) toneOf.set(id, [0, 1, 2, 3, 4, 5].map(vizTone).find(tone => !taken.has(tone)) ?? vizTone(0));
  }
  const axes: RadarAxis[] = MEASURES.map(measure => {
    const known = subFerrets.flatMap(row => measure.read(row) ?? []);
    const max = Math.max(0, ...known);
    return {
      key: measure.key,
      label: measure.label,
      max,
      maxText: known.length > 0 ? measure.text(max) : 'none known',
    };
  });
  const items = chosen.flatMap(id => {
    const row = subFerrets.find(other => other.ferret === id);
    return row === undefined
      ? []
      : [
          {
            key: id,
            label: row.name,
            tone: toneOf.get(id) ?? vizTone(0),
            values: MEASURES.map(measure => measure.read(row)),
            texts: MEASURES.map(measure => {
              const value = measure.read(row);
              return value === null ? measure.missing : measure.text(value);
            }),
          },
        ];
  });
  // One drawn shape is the largest on every axis whatever it is, which says nothing: it needs a second to be set against.
  const enough = items.filter(item => item.values.filter(value => value !== null).length >= MIN_KNOWN).length >= 2;
  const toggle = (id: FerretId): void => {
    const next = chosen.includes(id) ? chosen.filter(other => other !== id) : [...chosen, id];
    setRefused(next.length > MAX_PICKED);
    if (next.length <= MAX_PICKED) setPicked(next);
  };
  return (
    <>
      <LinkGraph
        format={usdText}
        links={links}
        more={Math.max(0, analysis.subFerretsTotal - links.length)}
        nodes={nodes}
        title="Who started whom"
      />
      {subFerrets.length < 2 ? null : (
        <div className="ctx-sec">
          <p className="ctx-cap">Pick up to {MAX_PICKED} to compare:</p>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset brings borders and padding the chip row does not want */}
          <div
            className="ctx-scope max-h-32 flex-wrap overflow-y-auto"
            role="group"
            aria-label="Sub-ferrets to compare"
          >
            {subFerrets.map(row => (
              <button
                aria-pressed={chosen.includes(row.ferret)}
                key={row.ferret}
                onBlur={() => setHover(null)}
                onClick={() => toggle(row.ferret)}
                onFocus={() => setHover(row.ferret)}
                onPointerEnter={() => setHover(row.ferret)}
                onPointerLeave={() => setHover(null)}
                type="button"
              >
                {chosen.includes(row.ferret) ? (
                  <span className="ctx-sw" style={{ background: toneOf.get(row.ferret) }} />
                ) : null}
                {row.name}
              </button>
            ))}
          </div>
          {refused ? (
            <p className="ctx-warn" role="status">
              Only {MAX_PICKED} can be compared at once: unpick one first.
            </p>
          ) : null}
          {enough ? (
            <RadarChart
              axes={axes}
              hideNames
              hideTitle
              items={items}
              lit={hover !== null && chosen.includes(hover) ? hover : null}
              note={`Each axis is scaled to the largest of all ${String(subFerrets.length)} sub-ferrets listed. Brief and result are estimated (~).`}
              title="Sub-ferrets side by side"
            />
          ) : (
            <p className="ctx-cap">
              A shape needs at least two picked sub-ferrets that each have {MIN_KNOWN} known measures; the table below
              has every figure.
            </p>
          )}
        </div>
      )}
    </>
  );
}
