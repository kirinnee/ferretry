/** The ranked insights of an analysis, each citing the turns that show it, and the dialog that turns one into a lesson. */
import { Button, Dialog, FormFailure, FormField, SegmentedChoice, Textarea } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { LESSON_RULE_MAX_CHARS, LessonsEndpoints } from '@ferretry/plugin-lessons/contract';
import { useState } from 'react';
import type { ContextAnalysis, ContextEvidence, ContextInsight } from '../../../contract/index.ts';
import { DaemonCallError, type UsageClient } from '../../shell.ts';
import { estimate, tokensText } from './format.ts';

const sized = (tokens: { readonly tokens: number; readonly estimated: boolean }): string =>
  tokens.estimated ? estimate(tokens.tokens) : tokensText(tokens.tokens);

const citationText = (item: ContextEvidence): string =>
  item.tokens === null ? item.detail : `${item.detail} ${sized(item.tokens)} tokens.`;

/** A citation per piece of evidence, keyed by its turn and words so it stays open when a poll reorders the turns. */
function citationsOf(insight: ContextInsight) {
  const perTurn = new Map<string, number>();
  const seenTurn = new Map<string, number>();
  const seenRead = new Map<string, number>();
  const turnOf = (item: ContextEvidence): string => `${item.ferret}#${item.turn}`;
  for (const item of insight.evidence) perTurn.set(turnOf(item), (perTurn.get(turnOf(item)) ?? 0) + 1);
  return insight.evidence.map(item => {
    const turn = turnOf(item);
    const place = (seenTurn.get(turn) ?? 0) + 1;
    seenTurn.set(turn, place);
    const read = `${turn}~${item.detail}`;
    const twin = (seenRead.get(read) ?? 0) + 1;
    seenRead.set(read, twin);
    const total = perTurn.get(turn) ?? 1;
    return {
      id: `${insight.id}|${read}${twin > 1 ? `#${twin}` : ''}`,
      label: (name: string) => `${name} #${item.turn}${total > 1 ? ` (${place} of ${total})` : ''}`,
      item,
    };
  });
}

export function InsightList({
  analysis,
  client,
}: {
  readonly analysis: ContextAnalysis;
  readonly client: UsageClient;
}) {
  const [asked, setAsked] = useState<ContextInsight | undefined>(undefined);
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
                <span className={insight.savings === null ? 'ctx-mut' : undefined}>
                  {insight.savings === null ? 'size not known' : `${sized(insight.savings)} tokens`}
                </span>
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

type Sending =
  | { readonly kind: 'editing' | 'sending' }
  | { readonly kind: 'failed'; readonly why: string }
  | { readonly kind: 'filed'; readonly summary: string };

/** The rule is the person's own to edit; it is filed as a proposal in Lessons with the cited turns, and applies nothing. */
function SuggestLesson({
  client,
  ferret,
  insight,
  onClose,
}: {
  readonly client: UsageClient;
  readonly ferret: string;
  readonly insight: ContextInsight;
  readonly onClose: () => void;
}) {
  const [rule, setRule] = useState(insight.rule);
  const [scope, setScope] = useState<'global' | 'repo'>('global');
  const [state, setState] = useState<Sending>({ kind: 'editing' });
  const send = async (): Promise<void> => {
    setState({ kind: 'sending' });
    try {
      const lessons = endpointsClient(LessonsEndpoints, client);
      const answer = await lessons.fromEvidence({
        body: LessonsEndpoints.fromEvidence.request.parse({
          ferretId: ferret,
          rule: rule.trim(),
          scope,
          evidence: insight.evidence.map(item => ({ ferretId: item.ferret, turn: item.turn })),
        }),
      });
      setState({ kind: 'filed', summary: answer.summary });
    } catch (error) {
      const why =
        error instanceof DaemonCallError || error instanceof Error
          ? error.message
          : 'The suggestion could not be sent.';
      setState({ kind: 'failed', why });
    }
  };
  const filed = state.kind === 'filed';
  return (
    <Dialog
      open
      onClose={onClose}
      title="Suggest a lesson"
      width="460px"
      footer={
        <>
          <Button onClick={onClose} size="sm" type="button" variant="ghost">
            {filed ? 'Close' : 'Cancel'}
          </Button>
          {filed ? null : (
            <Button
              data-suggest-send=""
              disabled={state.kind === 'sending' || rule.trim() === ''}
              onClick={() => void send()}
              size="sm"
              type="button"
              variant="primary"
            >
              Suggest
            </Button>
          )}
        </>
      }
    >
      <div className="ctx-suggest" data-context-suggest="">
        <p className="ctx-cap">{insight.title}</p>
        {state.kind === 'filed' ? (
          <p role="status">{state.summary} Nothing is applied until you accept and apply it in Lessons.</p>
        ) : (
          <>
            <FormField id="ctx-lesson-rule" label="The rule" help="Change it before you send it: it is your lesson.">
              <Textarea
                id="ctx-lesson-rule"
                maxLength={LESSON_RULE_MAX_CHARS}
                onChange={event => setRule(event.target.value)}
                rows={4}
                value={rule}
              />
            </FormField>
            <SegmentedChoice
              label="Who it is for"
              onChange={setScope}
              options={[
                { value: 'global', label: 'Every ferret' },
                { value: 'repo', label: 'This project' },
              ]}
              value={scope}
            />
            <FormFailure message={state.kind === 'failed' ? state.why : null} />
            <p className="ctx-cap">
              It is added to Lessons as a suggestion to review. {insight.evidence.length} cited{' '}
              {insight.evidence.length === 1 ? 'turn goes' : 'turns go'} with it.
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
