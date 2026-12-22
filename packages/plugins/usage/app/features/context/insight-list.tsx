import { useState } from 'react';
import type { ContextAnalysis, ContextEvidence, ContextInsight } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';
import { estimate, tokensText } from './format.ts';
import { SuggestLesson } from './suggest-lesson.tsx';

const citationText = (item: ContextEvidence): string =>
  item.tokens === null
    ? item.detail
    : `${item.detail} ${item.tokens.estimated ? estimate(item.tokens.tokens) : tokensText(item.tokens.tokens)} tokens.`;

interface Citation {
  /** One control's identity: the insight, the turn, and WHAT that read says (never its place in the list). */
  readonly id: string;
  /** `mara #3`, and `mara #3 (2 of 3)` when the turn cites several reads of one insight. */
  readonly label: (name: string) => string;
  readonly item: ContextEvidence;
}

/**
 * The citations of one insight. A turn may contribute several reads to it (two files read again in one turn), so the turn
 * alone is not a control's identity: each read is named by its own sentence, so a poll that lists a turn's reads in
 * another order leaves the open citation on the same read. Only reads whose sentences are identical fall back to their
 * order, and then they ARE interchangeable. The label's "(2 of 3)" is the place in the list and only a caption.
 */
function citationsOf(insight: ContextInsight): readonly Citation[] {
  const per = new Map<string, number>();
  for (const item of insight.evidence) {
    const turn = `${item.ferret}#${String(item.turn)}`;
    per.set(turn, (per.get(turn) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  const seenText = new Map<string, number>();
  return insight.evidence.map(item => {
    const turn = `${item.ferret}#${String(item.turn)}`;
    const place = (seen.get(turn) ?? 0) + 1;
    seen.set(turn, place);
    const read = `${turn}~${item.detail}`;
    const twin = (seenText.get(read) ?? 0) + 1;
    seenText.set(read, twin);
    const total = per.get(turn) ?? 1;
    return {
      id: `${insight.id}|${read}${twin > 1 ? `#${String(twin)}` : ''}`,
      label: name => `${name} #${String(item.turn)}${total > 1 ? ` (${String(place)} of ${String(total)})` : ''}`,
      item,
    };
  });
}

const savingsText = (insight: ContextInsight): string =>
  insight.savings === null
    ? 'size not known'
    : `${insight.savings.estimated ? estimate(insight.savings.tokens) : tokensText(insight.savings.tokens)} tokens`;

/**
 * WHAT TO CHANGE, largest saving first. Each row names the turns that show it (`ferret #turn`) and offers to suggest a
 * lesson: a pre-filled sentence the person edits, filed as a suggestion and never applied. A saving is `~` when it is counted
 * from bytes and plain when it is measured; one whose size is not known says so and follows the sized ones.
 */
export function InsightList({
  analysis,
  client,
}: {
  readonly analysis: ContextAnalysis;
  readonly client: UsageClient;
}) {
  const [asked, setAsked] = useState<ContextInsight | undefined>(undefined);
  // The citation that is open: `insight id`, the cited ferret and turn, and which of that turn's reads.
  const [cited, setCited] = useState<string | undefined>(undefined);
  const { insights, members } = analysis;
  if (insights.length === 0)
    return (
      <p className="ctx-cap" data-context-insights="">
        Nothing stands out: no repeated reads, no avoidable cache misses and no loaded-but-unused MCP server or skill in
        what was read.
      </p>
    );
  const name = (id: string): string => members.find(member => member.id === id)?.name ?? id;
  return (
    <div data-context-insights="">
      <ol className="ctx-ins">
        {insights.map(insight => {
          const citations = citationsOf(insight);
          return (
            <li key={insight.id}>
              <div className="ctx-ins-main">
                <b>{insight.title}</b>
                <span className="ctx-mut">{insight.detail}</span>
                {insight.evidence.length === 0 ? null : (
                  <span className="ctx-ev">
                    {citations.map(({ id, label, item }) => (
                      <button
                        key={id}
                        type="button"
                        className="ctx-cite ctx-mono"
                        data-context-citation=""
                        aria-expanded={cited === id}
                        onClick={() => setCited(cited === id ? undefined : id)}
                      >
                        {label(name(item.ferret))}
                      </button>
                    ))}
                    {insight.evidenceTotal > insight.evidence.length ? (
                      <span className="ctx-mut">+{insight.evidenceTotal - insight.evidence.length} more</span>
                    ) : null}
                    {citations.map(({ id, item }) =>
                      cited === id ? (
                        <p key={`ev-${id}`} className="ctx-evbody" data-context-evidence="">
                          <strong>
                            {name(item.ferret)} turn {item.turn}:
                          </strong>{' '}
                          {citationText(item)}
                        </p>
                      ) : null,
                    )}
                  </span>
                )}
              </div>
              <div className="ctx-ins-side">
                <span className={insight.savings === null ? 'ctx-mut' : undefined}>{savingsText(insight)}</span>
                <button type="button" className="ctx-btn" data-suggest-lesson="" onClick={() => setAsked(insight)}>
                  Suggest lesson
                </button>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="ctx-cap">
        Ranked by the tokens each would save. Suggestions only: nothing is changed or applied for you.
      </p>
      {asked === undefined ? null : (
        <SuggestLesson client={client} ferret={analysis.ferret} insight={asked} onClose={() => setAsked(undefined)} />
      )}
    </div>
  );
}
