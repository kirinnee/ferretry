import { type RadarAxis, LinkGraph, type LinkGraphNode, RadarChart } from '@ferretry/app/ui';
import { useState } from 'react';
import type { ContextAnalysis, ContextSubFerret } from '../../../contract/index.ts';
import { estimate, tokensText, usdText } from './format.ts';
import { colourOfFerret } from './growth-chart.tsx';

const MAX_PICKED = 3;

/** The radar's measures: how to read one from a row and how to write it (`null` = not known, never drawn as 0). */
const MEASURES: readonly {
  key: string;
  label: string;
  read: (row: ContextSubFerret) => number | null;
  text: (value: number) => string;
  missing: string;
}[] = [
  { key: 'turns', label: 'Turns', read: row => row.turns, text: String, missing: '' },
  { key: 'cost', label: 'Cost', read: row => row.costUsdMicros, text: usdText, missing: 'unpriced' },
  { key: 'peak', label: 'Peak context', read: row => row.peak, text: tokensText, missing: 'not known' },
  { key: 'brief', label: 'Brief ↓', read: row => row.brief?.tokens ?? null, text: estimate, missing: 'not recorded' },
  { key: 'result', label: 'Result ↑', read: row => row.result?.tokens ?? null, text: estimate, missing: 'none yet' },
];

/** The first three by cost, dearest first; an unpriced one comes after every priced one. */
const costliest = (rows: readonly ContextSubFerret[]): readonly string[] =>
  [...rows]
    .sort((a, b) => (b.costUsdMicros ?? -1) - (a.costUsdMicros ?? -1))
    .slice(0, MAX_PICKED)
    .map(row => row.ferret);

/** Who started whom (area = cost), and up to three picked sub-ferrets side by side. */
export function SubFerretsCool({ analysis }: { readonly analysis: ContextAnalysis }) {
  const { subFerrets, members } = analysis;
  const [picked, setPicked] = useState<readonly string[] | null>(null);
  const [refused, setRefused] = useState(false);
  const nameOf = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  const listed = new Set<string>(subFerrets.map(row => row.ferret));
  // A parent that is not itself listed (the root of the pack) is a node whose cost this page does not give.
  const parents = [...new Set(subFerrets.map(row => row.parent as string))].filter(id => !listed.has(id));
  const nodes: LinkGraphNode[] = [
    ...parents.map(id => ({ id, label: nameOf(id), value: null, text: 'cost not given here' })),
    ...subFerrets.map(row => ({
      id: row.ferret,
      label: row.name,
      value: row.costUsdMicros,
      text: row.costUsdMicros === null ? 'unpriced' : usdText(row.costUsdMicros),
      tone: colourOfFerret(analysis, row.ferret),
    })),
  ];
  const chosen = (picked ?? costliest(subFerrets)).filter(id => listed.has(id));
  const axes: RadarAxis[] = MEASURES.map(measure => {
    const max = Math.max(0, ...subFerrets.map(row => measure.read(row) ?? 0));
    return { key: measure.key, label: measure.label, max, maxText: max > 0 ? measure.text(max) : 'none known' };
  });
  const toggle = (id: string): void => {
    const next = chosen.includes(id) ? chosen.filter(other => other !== id) : [...chosen, id];
    setRefused(next.length > MAX_PICKED);
    if (next.length <= MAX_PICKED) setPicked(next);
  };
  return (
    <>
      <LinkGraph
        format={usdText}
        links={subFerrets.map(row => ({ from: row.parent, to: row.ferret }))}
        nodes={nodes}
        title="Who started whom"
      />
      {subFerrets.length < 2 ? null : (
        <div className="ctx-sec">
          <p className="ctx-cap">Pick up to {MAX_PICKED} to compare:</p>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset brings borders and padding the chip row does not want */}
          <div className="ctx-scope" role="group" aria-label="Sub-ferrets to compare">
            {subFerrets.map(row => (
              <button
                aria-pressed={chosen.includes(row.ferret)}
                key={row.ferret}
                onClick={() => toggle(row.ferret)}
                type="button"
              >
                {row.name}
              </button>
            ))}
          </div>
          {refused ? (
            <p className="ctx-warn" role="status">
              Only {MAX_PICKED} can be compared at once: unpick one first.
            </p>
          ) : null}
          <RadarChart
            axes={axes}
            items={chosen.flatMap(id => {
              const row = subFerrets.find(other => other.ferret === id);
              return row === undefined
                ? []
                : [
                    {
                      key: id,
                      label: row.name,
                      tone: colourOfFerret(analysis, id),
                      values: MEASURES.map(measure => measure.read(row)),
                      texts: MEASURES.map(measure => {
                        const value = measure.read(row);
                        return value === null ? measure.missing : measure.text(value);
                      }),
                    },
                  ];
            })}
            note={`Each axis is scaled to the largest of all ${String(subFerrets.length)} sub-ferrets listed. Brief and result are estimated (~).`}
            title="Sub-ferrets side by side"
          />
        </div>
      )}
    </>
  );
}
