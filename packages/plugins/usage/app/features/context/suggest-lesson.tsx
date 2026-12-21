import {
  AgentLessonToolResultSchema,
  LESSON_RULE_MAX_CHARS,
  ProposalFromEvidenceRequestSchema,
} from '@ferretry/plugin-lessons/contract';
import { Button, Dialog, FormFailure, FormField, SegmentedChoice, Textarea } from '@ferretry/app/ui';
import { useState } from 'react';
import type { ContextInsight } from '../../../contract/index.ts';
import { callRefusal, type UsageClient } from '../../shell.ts';

type Scope = 'global' | 'repo';

/**
 * SUGGEST A LESSON from an insight. The sentence is pre-filled and the person's to change before anything is sent; sending
 * files a PENDING suggestion in Lessons (`fleet.configure`, with the passkey step-up a remote device needs). It never
 * accepts or applies it: that stays a separate act on the Lessons board.
 */
export function SuggestLesson({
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
  const [scope, setScope] = useState<Scope>('global');
  const [state, setState] = useState<
    | { readonly kind: 'editing' }
    | { readonly kind: 'sending' }
    | { readonly kind: 'failed'; readonly why: string }
    | { readonly kind: 'filed'; readonly summary: string }
  >({ kind: 'editing' });
  const send = async (): Promise<void> => {
    setState({ kind: 'sending' });
    try {
      const body = ProposalFromEvidenceRequestSchema.parse({
        ferretId: ferret,
        rule: rule.trim(),
        scope,
        evidence: insight.evidence.map(item => ({ ferretId: item.ferret, turn: item.turn })),
      });
      const answer = AgentLessonToolResultSchema.parse(
        await client.call('POST /v1/lessons/proposals/from-evidence', { body }),
      );
      setState({ kind: 'filed', summary: answer.summary });
    } catch (error) {
      const refusal = callRefusal(error);
      setState({
        kind: 'failed',
        why: refusal?.message ?? (error instanceof Error ? error.message : 'The suggestion could not be sent.'),
      });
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
        {filed ? (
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
