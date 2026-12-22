import { DonutChart, type DonutSlice, vizTone } from '@ferretry/app/ui';
import type { ContextFixedLoad } from '../../../contract/index.ts';
import { estimate } from './format.ts';

const LARGEST = 5;

/**
 * WHAT FILLS THE FIRST REQUEST, as one ring: the five largest recorded parts, the rest as one, and the harness's own part.
 * Only when the launch recorded the parts and the harness's part is known: otherwise they are not a whole and the table says it.
 * The middle is the sum of the slices (~), which can differ from the measured first request.
 */
export function FixedLoadDonut({ fixedLoad }: { readonly fixedLoad: ContextFixedLoad }) {
  if (fixedLoad.record.status !== 'recorded' || fixedLoad.unrecorded === null) return null;
  const sized = fixedLoad.rows.flatMap(row => (row.size === null ? [] : [{ row, tokens: row.size.tokens }]));
  const ranked = [...sized].sort((a, b) => b.tokens - a.tokens);
  const rest = ranked.slice(LARGEST);
  const slices: DonutSlice[] = ranked.slice(0, LARGEST).map(({ row, tokens }, index) => ({
    key: `${row.kind}:${row.name}`,
    label: row.name,
    value: tokens,
    text: estimate(tokens),
    tone: vizTone(index),
  }));
  if (rest.length > 0) {
    const value = rest.reduce((sum, part) => sum + part.tokens, 0);
    slices.push({
      key: 'other',
      label: `Other parts (${String(rest.length)})`,
      value,
      text: estimate(value),
      tone: 'var(--fg-soft)',
    });
  }
  const harness = fixedLoad.unrecorded.tokens;
  slices.push({
    key: 'harness',
    label: 'System prompt and built-in tools',
    value: harness,
    text: estimate(harness),
    tone: 'var(--border-strong)',
  });
  const unsized = fixedLoad.rows.length - sized.length;
  return (
    <DonutChart
      centre={{ value: slices.reduce((sum, slice) => sum + slice.value, 0), label: 'at start' }}
      format={estimate}
      hideTitle
      note={
        unsized === 0
          ? undefined
          : `${String(unsized)} ${unsized === 1 ? 'part has' : 'parts have'} no recorded size; ${unsized === 1 ? 'it is' : 'they are'} counted inside "System prompt and built-in tools".`
      }
      slices={slices}
      title="What fills the first request"
    />
  );
}
