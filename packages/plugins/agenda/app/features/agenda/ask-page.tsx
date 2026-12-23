/**
 * ONE ASK'S PAGE (G1, the smallest working view): its title, why and the answer buttons. The rich item view (recommendation,
 * the ferret's notes, its messages, its conversation) is PAUSED: it becomes the topic document view.
 *
 * An answer shows at once (the ask leaves every list the moment it is given) and says "Sent" when the machine has it. A
 * refusal says the machine's own words and the ask is back where it was. An ask another plugin owns draws that plugin's card
 * by its RAISER (`ask-renderers.tsx`).
 */

import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAsk } from '../../hooks/use-ask.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { type AskAnswer, askAnswers, descriptionTextTarget, skipBody, snoozeBody } from '../../lib/ask-answer.ts';
import { ferretLabel } from '../../lib/ferret-names.ts';
import { askAge, pacificMoment } from '../../lib/ask-time.ts';
import { useAgendaReferenceFacts } from '../../hooks/use-agenda-reference-facts.ts';
import { agendaReferenceSurface } from '../../lib/agenda-references.ts';
import {
  Button,
  WorkProse,
  ReferenceSurfaceProvider,
  useFerretWorkspace,
  useProjectReferences,
  useReferenceSurface,
  useRouter,
} from '../../shell.ts';
import { WhatChanged } from '../changes/what-changed.tsx';
import { type AgendaRound, type AgendaRoundReply, answerAgendaRound } from '../../lib/agenda-round.ts';
import { AgendaRoundView, useAgendaRound } from './agenda-round.tsx';
import { askFormFor, askFromOf } from './ask-renderers.tsx';

/** Where an answer stands on this page. */
type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent'; readonly maybe: boolean }
  | { readonly kind: 'refused'; readonly message: string };

const HOUR = 3_600_000;
const SNOOZES: readonly { readonly label: string; readonly ms: number }[] = [
  { label: 'In 1 hour', ms: HOUR },
  { label: 'In 4 hours', ms: 4 * HOUR },
  { label: 'Tomorrow', ms: 24 * HOUR },
];

const wordsOf = (failure: unknown): string =>
  failure instanceof Error && failure.message !== '' ? failure.message : 'The machine did not take that answer.';

export interface AskPageProps {
  readonly runtime: AgendaRuntime;
  readonly ask: string;
  /** Where "Back" goes. */
  readonly onBack: () => void;
}

/** What the ask's words may link to: the ferrets this machine names, the projects it holds and, for an ask from a ferret, that ferret's files. */
function AskReferences({
  runtime,
  ferret,
  children,
}: {
  readonly runtime: AgendaRuntime;
  readonly ferret: string | undefined;
  readonly children: ReactNode;
}) {
  const { navigate } = useRouter();
  const workspace = useFerretWorkspace();
  const subject = useMemo(
    () =>
      ferret === undefined
        ? undefined
        : {
            id: ferret,
            showFiles: () => {
              if (workspace?.ferret === ferret) workspace.showPanel('files');
            },
          },
    [ferret, workspace],
  );
  const facts = useAgendaReferenceFacts(runtime, navigate, subject);
  const outer = useReferenceSurface();
  // `+project`: proved by the owner of the project list on THIS machine, unless the surface the ask sits in already proves it.
  const projects = useProjectReferences(facts.daemonId, ferret, navigate);
  const surface = useMemo(
    () => ({
      ...(outer.projectReferenceResolver === undefined ? projects : {}),
      ...agendaReferenceSurface(outer, facts),
    }),
    [outer, facts, projects],
  );
  return <ReferenceSurfaceProvider surface={surface}>{children}</ReferenceSurfaceProvider>;
}

export function AskPage({ runtime, ask: id, onBack }: AskPageProps) {
  const { row, read, reload } = useAsk(runtime, id);
  const names = useSyncExternalStore(runtime.names.subscribe, runtime.names.getSnapshot, runtime.names.getSnapshot);
  useEffect(() => {
    void runtime.names.read(runtime.client);
  }, [runtime]);
  const [text, setText] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  /** Which button was pressed, so only that one spins while the answer is on its way. */
  const [pressed, setPressed] = useState<string | null>(null);
  const daemon = runtime.connection.daemonId;
  const shown = read.kind === 'ready' ? read.ask : undefined;
  const subject = shown ?? row;
  /** An agenda ask (an E7a object, whoever raised it) is answered in its own round, never with the generic Done row. */
  const agenda = subject?.type === 'agenda';
  const [roundTurn, setRoundTurn] = useState(0);
  const round = useAgendaRound(runtime, id, agenda, String(roundTurn));
  // A NEW open round (rewritten since, or the next one after a reply) starts with nothing pressed and no "Sent" lock; a refusal's
  // words stay until the next press, so the owner can read why the round moved on.
  const roundEtag = round.kind === 'ready' && round.round.state === 'open' ? round.round.etag : undefined;
  const lastEtag = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (roundEtag === undefined) return;
    if (lastEtag.current !== undefined && lastEtag.current !== roundEtag) {
      setPhase(held => (held.kind === 'sent' ? { kind: 'idle' } : held));
      setPressed(null);
    }
    lastEtag.current = roundEtag;
  }, [roundEtag]);
  /** Set the moment a press starts, so a second press in the same frame (before the page redraws) sends nothing. */
  const giving = useRef(false);
  const give = async (key: string, body: ReturnType<AskAnswer['body']>): Promise<void> => {
    if (subject === undefined || giving.current) return;
    giving.current = true;
    setPressed(key);
    setPhase({ kind: 'sending' });
    try {
      const outcome = await runtime.answers.give(daemon, subject, body);
      setPhase({ kind: 'sent', maybe: outcome === 'maybe' });
      reload();
    } catch (failure) {
      setPhase({ kind: 'refused', message: wordsOf(failure) });
    } finally {
      giving.current = false;
    }
  };
  const choose = async (held: AgendaRound, reply: AgendaRoundReply): Promise<void> => {
    if (giving.current) return;
    giving.current = true;
    setPressed(reply.type === 'choice' ? reply.choice : reply.type);
    setPhase({ kind: 'sending' });
    try {
      await answerAgendaRound(runtime.client, held, reply);
      setPhase({ kind: 'sent', maybe: false });
      reload();
      setRoundTurn(turn => turn + 1);
    } catch (failure) {
      // Nothing is in flight any more: the same button can be pressed again, and the round is read afresh (a stale etag is why a reply is refused).
      setPressed(null);
      setPhase({ kind: 'refused', message: wordsOf(failure) });
      setRoundTurn(turn => turn + 1);
    } finally {
      giving.current = false;
    }
  };
  if (subject === undefined) {
    return (
      <main className="fy-ask-page" data-ask-page="">
        <button onClick={onBack} type="button">
          Back
        </button>
        <p role={read.kind === 'reading' ? 'status' : 'alert'}>
          {read.kind === 'reading'
            ? 'Reading…'
            : read.kind === 'gone'
              ? 'That ask isn’t on this machine any more.'
              : 'Couldn’t read that ask.'}
        </p>
      </main>
    );
  }
  const open = subject.state === 'open';
  const answers = shown === undefined || !open ? [] : askAnswers(shown);
  const from =
    shown === undefined
      ? undefined
      : (askFromOf(shown, names) ?? (shown.raiser === 'mcp' ? { ferret: '', ferretName: '' } : undefined));
  const forms = shown === undefined || from === undefined ? {} : askFormFor(daemon, shown, from);
  // MCP's own plan (the repository-files approval) takes the place of the answer buttons, but the owner can still leave it: Skip and the snoozes stay.
  const keepsSkip = forms.planForm !== undefined && shown?.raiser === 'mcp';
  const sendable = phase.kind !== 'sending' && phase.kind !== 'sent';
  const spinning = (key: string): boolean => phase.kind === 'sending' && pressed === key;
  return (
    <main className="fy-ask-page" data-ask-page="" data-ask={subject.id}>
      <button onClick={onBack} type="button">
        Back
      </button>
      <header className="fy-ask-page__section">
        <h1 className="fy-ask-page__title">{subject.title}</h1>
        <p className="fy-ask-page__meta">
          <span>{subject.ref}</span>
          {subject.from === undefined ? null : <span>from {ferretLabel(names, subject.from)}</span>}
          <span>{askAge(subject.at)}</span>
          {subject.waiting === 'snoozed' && subject.snoozedUntil !== undefined ? (
            <span>snoozed until {pacificMoment(subject.snoozedUntil)}</span>
          ) : null}
          {open ? null : <span data-ask-closed="">{subject.state}</span>}
        </p>
      </header>
      {open &&
      shown !== undefined &&
      (forms.planForm === undefined || keepsSkip) &&
      (forms.inputForm === undefined || shown.type === 'input') ? (
        <section aria-label="Answer" className="fy-ask-page__section" data-ask-answer="">
          {shown.type === 'input' ? <p data-ask-input-note="">Answer it in its input form.</p> : null}
          {answers.length > 0 && !keepsSkip ? (
            <textarea
              aria-label="Your words"
              className="fy-ask-page__note"
              onChange={event => setText(event.target.value)}
              placeholder="Your words (optional)"
              value={text}
            />
          ) : null}
          <div className="fy-ask-page__answers">
            {(keepsSkip ? [] : answers).map(answer => (
              <Button
                busy={spinning(answer.key)}
                data-primary={answer.primary ? '' : undefined}
                disabled={!sendable || (answer.needsText && text.trim() === '')}
                key={answer.key}
                onClick={() => void give(answer.key, answer.body(text))}
                type="button"
              >
                {answer.label}
              </Button>
            ))}
          </div>
          <div className="fy-ask-page__tools">
            <Button
              busy={spinning('skip')}
              busyLabel="Sending…"
              disabled={!sendable}
              onClick={() => void give('skip', skipBody(shown, text))}
              type="button"
            >
              Skip
            </Button>
            {(agenda ? [] : SNOOZES).map(snooze => (
              <Button
                busy={spinning(snooze.label)}
                busyLabel="Sending…"
                disabled={!sendable}
                key={snooze.label}
                onClick={() =>
                  void give(snooze.label, snoozeBody(shown, new Date(Date.now() + snooze.ms).toISOString()))
                }
                type="button"
              >
                {snooze.label}
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      {agenda && open ? (
        <AskReferences ferret={subject.from} runtime={runtime}>
          <AgendaRoundView
            daemon={daemon}
            disabled={!sendable}
            id={id}
            onChoose={(held, reply) => void choose(held, reply)}
            pressed={phase.kind === 'sending' ? pressed : null}
            read={round}
          />
        </AskReferences>
      ) : null}
      {phase.kind === 'sending' ? <p role="status">Sending…</p> : null}
      {phase.kind === 'sent' ? (
        <p className="fy-ask-page__sent" data-ask-sent="" role="status">
          {phase.maybe ? 'Sent — the machine may already have had it.' : 'Sent'}
        </p>
      ) : null}
      {phase.kind === 'refused' ? (
        <p className="fy-ask-page__error" data-ask-refused="" role="alert">
          {phase.message}
        </p>
      ) : null}
      {forms.planForm}
      {forms.inputForm}
      {forms.details}
      {read.kind === 'failed' ? (
        <p className="fy-ask-page__error">Couldn’t read the whole ask: showing its summary.</p>
      ) : null}
      {shown === undefined ? null : (
        <AskReferences ferret={subject.from} runtime={runtime}>
          <section className="fy-ask-page__section" data-ask-why="">
            <WorkProse
              docKey={`agenda:${id}:why`}
              // A plugin may change how a NOTICE's description is drawn, open or closed, and no other kind of ask's (a question,
              // an option, an answer or the record of what was approved is drawn exactly as written).
              {...(descriptionTextTarget(shown.type) === undefined ? {} : { postProcessing: 'agenda-text' as const })}
              text={shown.why}
            />
          </section>
        </AskReferences>
      )}
      {/* After everything above it, so its arrival moves nothing. */}
      {subject.type === 'topic' || subject.type === 'agenda' ? (
        <WhatChanged
          id={subject.id}
          key={`${subject.type}:${subject.id}`}
          kind={subject.type}
          runtime={runtime}
          version={shown === undefined ? '' : String(shown.version)}
        />
      ) : null}
    </main>
  );
}
