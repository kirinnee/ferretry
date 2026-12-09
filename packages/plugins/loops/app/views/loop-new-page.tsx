/** NEW LOOP FROM A TEMPLATE: pick one, fill a short form; whatever loosens is held and says "Waits for your OK". */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import { LOOP_TEMPLATES, type LoopTemplate, type LoopWriteAnswer } from '../../contract/index.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { loopPath, loopsPath, navigateTo } from '../lib/paths.ts';
import { useRequestId } from '../lib/use-request-id.ts';
import { buildNew, formFromTemplate, type LoopForm } from '../lib/vm-form.ts';
import { LoopFormFields } from './loop-form.tsx';
import { Waiting } from './parts/parts.tsx';

export const LoopNewPage = ({
  runtime,
  projects = [],
}: {
  readonly runtime: LoopsRuntime;
  readonly projects?: readonly string[];
}) => {
  const [template, setTemplate] = useState<LoopTemplate | undefined>(undefined);
  const [form, setForm] = useState<LoopForm | undefined>(undefined);
  const [answer, setAnswer] = useState<LoopWriteAnswer | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const built = form === undefined ? undefined : buildNew(form, template?.id);
  const requestId = useRequestId(built?.ok === true ? built.value : undefined);

  if (form === undefined || template === undefined)
    return (
      <section className="fy-loops" aria-label="New loop">
        <RouteLink to={loopsPath()} onNavigate={navigateTo} className="fy-loops-link">
          ← All loops
        </RouteLink>
        <h1>New loop</h1>
        <p>Pick a template. You can change everything on the next screen.</p>
        <ul className="fy-loops-list">
          {LOOP_TEMPLATES.map(each => (
            <li key={each.id} className="fy-loops-row">
              <button
                type="button"
                className="fy-loops-row__link"
                onClick={() => {
                  setTemplate(each);
                  setForm(formFromTemplate(each, 'unfiled', ''));
                }}
              >
                <strong>{each.body.title}</strong>
                <span>{each.summary}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  const submit = async (): Promise<void> => {
    if (built === undefined || !built.ok) {
      setProblem(built?.ok === false ? built.problem : 'Fill in the form first.');
      return;
    }
    setProblem(undefined);
    setSending(true);
    const reply = await runtime.loops.create(built.value, requestId);
    setSending(false);
    if (!reply.ok) setProblem(reply.error.message);
    else if (reply.value.outcome === 'applied') navigateTo(loopPath(reply.value.id));
    else setAnswer(reply.value);
  };

  return (
    <section className="fy-loops" aria-label="New loop">
      <h1>{template.body.title}</h1>
      <p>{template.summary}</p>
      <LoopFormFields form={form} onChange={setForm} projects={projects} lockProject={false} />
      <Waiting sentences={['A new loop waits for your OK. One OK covers creating it and switching it on.']} />
      {problem === undefined ? null : (
        <p className="fy-loops-note" role="alert">
          {problem}
        </p>
      )}
      {answer === undefined ? null : (
        <div role="status" className="fy-loops-note">
          <strong>Saved. Waits for your OK.</strong>
          <RouteLink to={loopsPath()} onNavigate={navigateTo} className="fy-loops-link">
            Back to the loops
          </RouteLink>
        </div>
      )}
      <Button variant="primary" busy={sending} disabled={sending || answer !== undefined} onClick={() => void submit()}>
        Create loop
      </Button>
    </section>
  );
};
