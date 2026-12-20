import { useState } from 'react';
import type { ContextAnalysis, ContextInsight } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';
import { estimate, tokensText } from './format.ts';
import { SuggestLesson } from './suggest-lesson.tsx';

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
        {insights.map(insight => (
          <li key={insight.id}>
            <div className="ctx-ins-main">
              <b>{insight.title}</b>
              <span className="ctx-mut">{insight.detail}</span>
              {insight.evidence.length === 0 ? null : (
                <span className="ctx-ev">
                  {insight.evidence.map(item => (
                    <code key={`${item.ferret}#${String(item.turn)}`} className="ctx-mono">
                      {name(item.ferret)} #{item.turn}
                    </code>
                  ))}
                  {insight.evidenceTotal > insight.evidence.length ? (
                    <span className="ctx-mut">+{insight.evidenceTotal - insight.evidence.length} more</span>
                  ) : null}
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
        ))}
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
