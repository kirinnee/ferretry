/** EDIT A LOOP: the same form, filled; what the edit would loosen is shown BEFORE send, and a held answer is "waiting", never "saved". */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import type { LoopWriteAnswer } from '../../contract/index.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { loopPath, navigateTo } from '../lib/paths.ts';
import { useHeld } from '../lib/use-held.ts';
import { useRequestId } from '../lib/use-request-id.ts';
import { buildEdit, formFromLoop, type LoopForm, looseningOf } from '../lib/vm-form.ts';
import { LoopFormFields } from './loop-form.tsx';
import { Failed, Loading, Waiting } from './parts/parts.tsx';

export const LoopEditPage = ({ runtime, id }: { readonly runtime: LoopsRuntime; readonly id: string }) => {
  const { state, reload } = useHeld(
    id,
    () => runtime.loops.peekLoop(id),
    () => runtime.loops.loop(id),
  );
  const [draft, setDraft] = useState<LoopForm | undefined>(undefined);
  const [answer, setAnswer] = useState<LoopWriteAnswer | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const loop = state.status === 'ready' ? state.value : undefined;
  const form = draft ?? (loop === undefined ? undefined : formFromLoop(loop));
  const built = loop === undefined || form === undefined ? undefined : buildEdit(loop, form);
  const requestId = useRequestId(built?.ok === true ? built.value : undefined);
  if (state.status === 'loading') return <Loading what="the loop" />;
  if (state.status === 'error') return <Failed refusal={state.refusal} retry={reload} />;
  if (loop === undefined || form === undefined) return null;
  const loosens = built?.ok === true ? looseningOf(loop, built.value) : [];

  const submit = async (): Promise<void> => {
    if (built === undefined || !built.ok) {
      setProblem(built?.ok === false ? built.problem : 'Nothing was changed.');
      return;
    }
    setProblem(undefined);
    setSending(true);
    const reply = await runtime.loops.edit(id, built.value, requestId);
    setSending(false);
    if (!reply.ok) setProblem(reply.error.message);
    else if (reply.value.outcome === 'applied') navigateTo(loopPath(id));
    else setAnswer(reply.value);
  };

  return (
    <section className="fy-loops" aria-label="Edit loop">
      <RouteLink to={loopPath(id)} onNavigate={navigateTo} className="fy-loops-link">
        ← Back to the loop
      </RouteLink>
      <h1>Edit {loop.title}</h1>
      <LoopFormFields form={form} onChange={setDraft} projects={[loop.project]} lockProject />
      {loosens.length === 0 || answer !== undefined ? null : (
        <div className="fy-loops-note" role="status">
          <strong>This needs your OK</strong>
          <ul>
            {loosens.map(sentence => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </div>
      )}
      {answer === undefined ? null : (
        <Waiting sentences={answer.sentences.length === 0 ? ['This change waits for you.'] : answer.sentences} />
      )}
      {problem === undefined ? null : (
        <p className="fy-loops-note" role="alert">
          {problem}
        </p>
      )}
      <Button variant="primary" busy={sending} disabled={sending || answer !== undefined} onClick={() => void submit()}>
        Save
      </Button>
    </section>
  );
};
