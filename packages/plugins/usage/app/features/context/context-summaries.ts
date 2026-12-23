/**
 * THE ONE CLOSED LINE OF EACH SECTION of the Context page: what the section answers, in a few words, so the page is useful with
 * every section shut. Pure and total; a figure that is not known says so, and never reads as 0.
 */
import type { ContextAnalysis } from '../../../contract/index.ts';
import { GROUP_LABELS } from '../commands/commands-model.ts';
import { estimate, percentText, tokensText, usdText } from './format.ts';

const SOURCE_WORD = {
  fixed: 'fixed load',
  'file-reads': 'file reads',
  'tool-results': 'tool results',
  messages: 'messages',
} as const;

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

export function growthSummary(analysis: ContextAnalysis): string {
  const peak = analysis.kpis.peak;
  if (peak === null) return 'No size was recorded.';
  const window = peak.window === null ? '' : ` of a ${tokensText(peak.window)} window`;
  const compactions =
    analysis.compactionsTotal === 0 ? 'never compacted' : `${plural(analysis.compactionsTotal, 'compaction')}`;
  return `Peak ${tokensText(peak.tokens)}${window}, ${compactions}`;
}

export function compareSummary(analysis: ContextAnalysis): string {
  return analysis.compare.status === 'ok'
    ? `Compared with ${plural(analysis.compare.packs, 'pack')} of yours`
    : `Needs ${String(analysis.compare.needed)} packs to compare, has ${String(analysis.compare.packs)}`;
}

export function insightsSummary(analysis: ContextAnalysis): string {
  const first = analysis.insights[0];
  if (first === undefined) return 'Nothing to change.';
  return `${plural(analysis.insights.length, 'suggestion')}, the first: ${first.title}`;
}

export function inputSummary(analysis: ContextAnalysis): string {
  const top = [...analysis.inputSources].sort((a, b) => b.sharePercent - a.sharePercent)[0];
  return top === undefined
    ? 'No input was billed.'
    : `Mostly ${SOURCE_WORD[top.source]}, ${percentText(top.sharePercent)}`;
}

export function fixedSummary(analysis: ContextAnalysis): string {
  const load = analysis.fixedLoad;
  if (load.record.status === 'none') return 'Not recorded for this launch.';
  // The first request is MEASURED and carries the system prompt and the built-in tools too: it is the number, when there is one.
  // Without it only the recorded parts are known, and the line says it is at least that.
  const items = `${plural(load.rows.length, 'item')} recorded`;
  return load.firstRequest === null
    ? `At least ${estimate(load.recorded.tokens)} before any work, ${items}`
    : `${tokensText(load.firstRequest)} before any work, ${items}`;
}

export function turnsSummary(analysis: ContextAnalysis): string {
  const dearest = analysis.costliest[0];
  const turns = plural(analysis.turnsTotal, 'turn');
  return dearest?.costUsdMicros == null ? turns : `${turns}, the dearest ${usdText(dearest.costUsdMicros)}`;
}

export function commandsSummary(analysis: ContextAnalysis): string {
  const first = analysis.commands.rows[0];
  return first === undefined
    ? 'No command ran.'
    : `${plural(analysis.commands.rows.length, 'kind')} of command, the dearest: ${GROUP_LABELS[first.group]}`;
}

export function toolsSummary(analysis: ContextAnalysis): string {
  const top = [...analysis.tools].sort((a, b) => b.returned.tokens - a.returned.tokens)[0];
  return top === undefined
    ? 'No tool was called.'
    : `${plural(analysis.tools.length, 'tool')}, most results from ${top.tool}`;
}

export function repeatsSummary(analysis: ContextAnalysis): string {
  return analysis.repeatsTotal === 0
    ? 'Nothing was read twice.'
    : `${plural(analysis.repeatsTotal, 'file')} read more than once`;
}

export function subFerretsSummary(analysis: ContextAnalysis): string {
  return analysis.subFerretsTotal === 0 ? 'No sub-ferrets.' : plural(analysis.subFerretsTotal, 'sub-ferret');
}
