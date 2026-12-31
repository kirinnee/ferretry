/**
 * Change model or account: the move of a ferret onto another account or model of ITS OWN CLI, guarded by the
 * daemon's in-operation preflight. There is deliberately no browser-side classifier here: the move route inspects
 * immediately before it writes and refuses what the ferret is running without changing it. The page then says, in one
 * calm card, what runs and what moving now would end, and "Move now" is the person's deliberate press past it: the
 * same `forceInflight` as Restart's "Restart anyway", which the daemon journals and tells the ferret about.
 *
 * The login field is the slot `ferrets.move-account`; this form owns the typed login, the model drop-down and the
 * request identity of the move. There is no review step: the daemon refuses what is in the way, and what is left to
 * decide (a command that would end, a smaller window) is asked after the press, where it is true.
 */

import {
  browserClipboardWriter,
  type ClipboardWriter,
  CopyButton,
  type ModelChoice,
  ModelSelect,
  Spinner,
} from '@ferretry/app/ui';
import { AlertOctagon, ArrowRight, ChevronRight, ShieldAlert } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ChosenFerretAccount,
  type ConvertibleHarness,
  isConvertibleHarness,
  type FerretSummary,
  harnessProductName,
  type MoveRefusal,
} from '../../../contract/index.ts';
import { ActionButton, Button } from '../../ui.ts';
import { AccountSlot, type RenderAccountSlot } from './account-slot.tsx';
import { moveCallFailure } from './call-failure.ts';
import {
  type MoveFailure,
  type MoveTarget,
  moveContextDecision,
  moveFailure,
  moveHasRuntimeChange,
  moveModelSuggestions,
  moveTarget,
  oneMillionVariant,
  withoutOneMillionVariant,
  type MoveCard,
  moveCardOf,
} from './move-model.ts';

/** Performs the move. The page hands the real one (by route key); a test hands a scripted one. */
export type MoveFerret = (target: MoveTarget, requestId: string) => Promise<FerretSummary>;
/**
 * The stable identity of ONE logical move.
 *
 * A move is destructive and the client retries its POST on transport failure, so the id has to outlive a single
 * call: every attempt at the same target must be the same operation to the daemon. It must equally NOT outlive the
 * target — once the reader picks a different account, model or downgrade answer, that is a new decision, and reusing
 * the previous id would have the daemon answer with the move the reader just changed their mind about.
 */
export const moveRequestKey = (ferret: string, input: MoveTarget): string =>
  JSON.stringify([ferret, input.agent, input.model ?? null, input.allowContextDowngrade, input.forceInflight === true]);

type MovePhase = 'form' | 'submitting' | 'downgrade' | 'refused';

const readableNumber = (value: number): string => new Intl.NumberFormat().format(value);

const NO_MODELS: readonly ModelChoice[] = Object.freeze([]);

/**
 * THE ONE THING A CHOSEN LOGIN MAY DO TO THE MODEL FIELD: OFFER. It may not write. Blank means "the login's usual model",
 * the daemon resolves that itself, and writing the default in would turn it into a pin the reader never asked for. The
 * login text must still agree with the chosen login: a reader who typed over it has changed the answer. Models the login
 * cannot serve are left out: the manifest has already said they cannot.
 */
const chosenAccountModels = (chosen: ChosenFerretAccount | null, agent: string): readonly ModelChoice[] =>
  chosen === null || chosen.wrapper !== agent.trim()
    ? NO_MODELS
    : chosen.models
        .filter(model => model.available)
        .map(model => ({
          id: model.id,
          available: true,
          ...(model.label === undefined ? {} : { label: model.label }),
          ...(model.fast === undefined ? {} : { fast: model.fast }),
        }));

/**
 * The entries of the Model drop-down: what the chosen login really offers, by name; then the current model and its
 * big-context kind when the login did not list them (moving login and keeping the window is the common move), the
 * big-context kind as an entry of its own.
 */
const modelEntries = (offered: readonly ModelChoice[], currentModel: string): readonly ModelChoice[] => {
  const nameOf = (id: string): string => offered.find(model => model.id === id)?.label ?? id;
  const extra = moveModelSuggestions(currentModel)
    .filter(id => !offered.some(model => model.id === id))
    .map(
      (id): ModelChoice => ({
        id,
        available: true,
        ...(id.toLowerCase().includes('[1m]')
          ? { label: `${nameOf(withoutOneMillionVariant(id))} with 1M context` }
          : {}),
      }),
    );
  return [...offered, ...extra];
};

export type AccountMoveSummary = FerretSummary & { readonly harness: ConvertibleHarness };
export const isAccountMovable = (summary: FerretSummary): summary is AccountMoveSummary =>
  isConvertibleHarness(summary.harness);

export interface ChangeAccountProps {
  readonly summary: AccountMoveSummary;
  readonly slot: RenderAccountSlot;
  readonly move: MoveFerret;
  readonly onCancel: () => void;
  readonly onMoved: (summary: FerretSummary) => void;
  /** Where "copy" puts a command; a test hands its own. */
  readonly write?: ClipboardWriter;
}

export function ChangeAccount({ summary, slot, move, onCancel, onMoved, write }: ChangeAccountProps) {
  const headingId = useId().replace(/:/gu, '');
  const agentFieldId = `${headingId}-agent`;
  const modelId = useId().replace(/:/gu, '');
  const currentAgent = summary.runtime ?? '';
  const currentModel = (summary.model ?? '').trim();
  const [agent, setAgent] = useState(currentAgent);
  const [model, setModel] = useState(currentModel);
  const [suggestedModelTakes, setSuggestedModelTakes] = useState(0);
  const [chosenAccount, setChosenAccount] = useState<ChosenFerretAccount | null>(null);
  const [phase, setPhase] = useState<MovePhase>('form');
  const [failure, setFailure] = useState<MoveFailure | null>(null);
  const [downgradeAcknowledged, setDowngradeAcknowledged] = useState(false);
  // The person's "Move now" for THIS target: it rides every later attempt at it (a smaller window can be asked after
  // it), and a different target is a new decision that asks again.
  const [forced, setForced] = useState(false);
  const submitLock = useRef(false);
  const liveIdentity = useRef(summary.id);
  liveIdentity.current = summary.id;
  // The request identity of the move currently on offer. Held in a ref, not state, because minting it must not
  // re-render, and because a repeated submit has to observe the SAME id the first submit used.
  const requestIdentity = useRef<{ key: string; id: string } | null>(null);

  // All local draft/error/acknowledgement state belongs to this exact ferret.
  // biome-ignore lint/correctness/useExhaustiveDependencies: ferret reset trigger, see above
  useLayoutEffect(() => {
    setAgent(currentAgent);
    setModel(currentModel);
    setPhase('form');
    setFailure(null);
    setDowngradeAcknowledged(false);
    setForced(false);
    setChosenAccount(null);
    submitLock.current = false;
    requestIdentity.current = null;
  }, [summary.id]);

  const target = useMemo(() => moveTarget(agent, model), [agent, model]);
  // GAP(ferrets): the summary carries neither the context window nor the tokens used, so a too-large conversation is
  // not caught here (the daemon refuses it) and a downgrade is judged from the model names alone.
  const context = moveContextDecision({ currentModel, targetModel: model });
  const hasRuntimeChange = moveHasRuntimeChange(currentAgent, currentModel, target);
  const canMove = target !== null && hasRuntimeChange && !context.conversationTooLarge;
  // The chosen login's models lead, because they are the ones the reader has just been given its word for; the
  // current model's own variants stay, because moving login and keeping the window is the common move.
  const entries = useMemo(
    () => modelEntries(chosenAccountModels(chosenAccount, agent), currentModel),
    [chosenAccount, agent, currentModel],
  );
  const live = chosenAccount !== null && chosenAccount.wrapper === agent.trim() ? chosenAccount : null;

  const editAgent = (next: string): void => {
    // The hidden form is still alive while the ferret is being moved: what its list does then must not bring the form back.
    if (submitLock.current) return;
    setAgent(next);
    // The chosen account is deliberately NOT cleared here: `chosenAccountModels` already refuses to offer it once
    // the text disagrees, and clearing it would additionally lose the choice when a reader types the same login back.
    setFailure(null);
    setDowngradeAcknowledged(false);
    setForced(false);
    setPhase('form');
  };

  const editModel = (next: string): void => {
    setModel(next);
    setFailure(null);
    setDowngradeAcknowledged(false);
    setForced(false);
    setPhase('form');
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canMove) void performMove(false);
  };

  const performMove = async (allowContextDowngrade: boolean, forceInflight = forced): Promise<void> => {
    if (
      submitLock.current ||
      target === null ||
      !hasRuntimeChange ||
      context.conversationTooLarge ||
      (allowContextDowngrade && !downgradeAcknowledged)
    )
      return;

    const submitted = summary.id;
    const input: MoveTarget = { ...target, allowContextDowngrade, ...(forceInflight ? { forceInflight: true } : {}) };
    // One id per logical target. A repeated press at the SAME target reuses it, so the daemon recognises the
    // second ask as the first one rather than relaunching twice; changing the target mints a new one.
    const key = moveRequestKey(summary.id, input);
    const identity = requestIdentity.current?.key === key ? requestIdentity.current : { key, id: crypto.randomUUID() };
    requestIdentity.current = identity;
    submitLock.current = true;
    setFailure(null);
    setForced(forceInflight);
    setPhase('submitting');
    try {
      const moved = await move(input, identity.id);
      if (liveIdentity.current !== submitted) return;
      onMoved(moved);
    } catch (error) {
      if (liveIdentity.current !== submitted) return;
      const next = moveFailure(moveCallFailure(error));
      setFailure(next);
      // Move now rides only a smaller-window question. Any other failure takes it back: a login or server fault, or a new
      // refusal, must be shown (and pressed) afresh, never forced over a command nobody was shown.
      if (next.kind !== 'context-downgrade') setForced(false);
      if (next.kind === 'context-downgrade' && !allowContextDowngrade) setPhase('downgrade');
      else if (next.kind === 'preflight-refused') setPhase('refused');
      else setPhase('form');
    } finally {
      if (liveIdentity.current === submitted) submitLock.current = false;
    }
  };

  // The form stays in the page while the ferret is being moved and while a question is asked, hidden: the login list keeps
  // its own choice and knows which login is the ferret's own when the person comes Back or a move did not go through.
  const formView = (
    <form className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-5" noValidate onSubmit={submit}>
      <div
        className="mx-auto grid w-full max-w-2xl grid-cols-[minmax(0,1fr)] gap-5 rounded-panel border border-border bg-surface-2 p-4"
        data-move-card=""
      >
        {/* Not a wrapping `<label>`: the rows are inside this control, and a click on one inside a label would
              be re-dispatched at the input and close the panel under the finger. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-ui text-fg">
          <span className="font-semibold" id={`${headingId}-agent-label`}>
            Login
          </span>
          <AccountSlot
            fallbackLabel="Login"
            field={{
              harness: summary.harness,
              value: agent,
              onValueChange: editAgent,
              onChosen: setChosenAccount,
              fallbackId: agentFieldId,
              labelId: `${headingId}-agent-label`,
              fallbackPlaceholder: 'claude-default',
              noAccounts: (
                <p className="m-0 text-ui text-muted" data-move-no-accounts="">
                  No login on this machine can run this ferret’s CLI.
                </p>
              ),
            }}
            render={slot}
          />
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <label className="text-ui font-semibold text-fg" htmlFor={modelId}>
            Model
          </label>
          <ModelSelect
            key={`${summary.id}:${live?.wrapper ?? ''}:${suggestedModelTakes}`}
            customIds
            customLabel="Another model…"
            defaultLabel="The login’s usual model"
            defaultModel={live?.defaultModel ?? null}
            id={modelId}
            models={entries}
            onChange={editModel}
            value={model}
            {...(write === undefined ? {} : { write })}
          />

          {context.conversationTooLarge ? (
            <div
              className="mt-2 rounded-panel border border-err bg-surface-2 p-panel text-ui leading-base text-err"
              role="alert"
            >
              <div className="flex items-start gap-sm">
                <AlertOctagon aria-hidden="true" className="mt-0.5 shrink-0" size={17} />
                <span>
                  This conversation no longer fits that model’s window. Pick the 1M context kind of it. Ferretry refuses
                  this even with a downgrade acknowledgement.
                </span>
              </div>
            </div>
          ) : context.isDowngrade && context.currentWindow !== undefined && context.targetWindow !== undefined ? (
            <div className="mt-2 rounded-panel border border-warn-border bg-surface-2 p-panel">
              <div className="flex items-start gap-sm text-warn">
                <ShieldAlert aria-hidden="true" className="mt-0.5 shrink-0" size={17} />
                <p className="m-0 text-ui leading-base">
                  This appears to reduce the context window from {readableNumber(context.currentWindow)} to{' '}
                  {readableNumber(context.targetWindow)} tokens. Ferretry checks that before it moves anything and asks
                  you once more if it is true.
                </p>
              </div>
            </div>
          ) : null}
        </div>

        <p className="m-0 text-ui leading-base text-muted" data-move-line="">
          Its chat goes along. A command it is running now would end.
        </p>

        {failure !== null ? (
          <div className="rounded-panel border border-err bg-surface-2 p-4" role="alert">
            <h2 className="m-0 text-title font-semibold text-fg">{failure.title}</h2>
            <p className="mt-2 break-words text-ui leading-base text-err">{failure.message}</p>
            <p className="mt-2 text-ui leading-base text-muted">{failure.guidance}</p>
          </div>
        ) : null}

        {!hasRuntimeChange && target !== null ? (
          <p className="m-0 text-ui leading-base text-warn" role="status">
            Choose another login or another model. Moving to the same ones would only restart {summary.name}.
          </p>
        ) : null}

        <details className="group" data-move-details="">
          <summary className="flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-1.5 text-ui font-medium text-fg-soft hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden="true" className="shrink-0 text-muted group-open:rotate-90" size={16} />
            Details
          </summary>
          <ul className="mt-1 grid list-disc gap-2 pl-5 text-ui leading-base text-muted">
            <li>
              Now on <span className="mono">{currentAgent === '' ? 'an unknown login' : currentAgent}</span>. Only{' '}
              {harnessProductName(summary.harness)} logins are offered: the two kinds cannot resume each other’s chat.
            </li>
            <li>
              A login Ferretry has never listed is used exactly as typed; Ferretry accepts or refuses it before it moves
              anything.
            </li>
            <li>
              Leave the model on “The login’s usual model” to take whatever that login starts with. The 1M kind is the
              one with the million-token window.
            </li>
            {context.windowUnknown ? (
              <li data-testid="move-window-unknown">
                The window of that model is not known here. Ferretry reads the real size before it moves anything, and
                asks you when the new window is smaller or cannot be read.
              </li>
            ) : null}
            <li>
              Ferretry looks at what {summary.name} is running just before it moves. If a command is running you are
              asked first, and {summary.name} is told which command was cut. A report of it is kept with the chat.
            </li>
          </ul>
        </details>

        <div className="flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
          <Button className="min-h-[44px]" onClick={onCancel} type="button">
            Cancel
          </Button>
          <Button className="min-h-[44px]" disabled={!canMove} type="submit" variant="primary">
            Move <ArrowRight aria-hidden="true" size={15} />
          </Button>
        </div>
      </div>
    </form>
  );

  const other: ReactNode =
    phase === 'form' ? null : phase === 'submitting' ? (
      <div
        className="flex min-h-[240px] flex-1 flex-col items-center justify-center gap-3 px-panel pb-6 text-center"
        data-move-submitting=""
        role="status"
      >
        <Spinner size={28} wait />
        <p className="m-0 text-title font-semibold text-fg">Moving {summary.name}…</p>
        <p className="m-0 max-w-xl text-ui leading-base text-muted">
          Keep this page open. A long conversation can take tens of seconds to resume.
        </p>
      </div>
    ) : phase === 'refused' && failure ? (
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-5">
        <div className="mx-auto grid w-full max-w-2xl grid-cols-[minmax(0,1fr)] gap-4 py-4">
          <RunningCommandCard
            card={moveCardOf(failure.inflight)}
            details={failure.message}
            from={currentAgent}
            ferretName={summary.name}
            onBack={() => {
              setFailure(null);
              setForced(false);
              setPhase('form');
            }}
            onMoveNow={() => performMove(false, true)}
            refusal={failure.inflight}
            to={target?.agent ?? agent.trim()}
            toModel={target?.model}
            write={write ?? browserClipboardWriter()}
          />
        </div>
      </div>
    ) : (
      // A smaller window the daemon found: the one thing left to decide, so the one place a second step stands.
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-5">
        {/* `minmax(0, 1fr)`, not the grid's `auto` track: an auto track grows to its longest unbroken line — a command,
          a job's argv — and on a phone that pushed the cards past the gutter. */}
        <div className="mx-auto grid w-full max-w-2xl grid-cols-[minmax(0,1fr)] gap-4 py-4">
          {failure ? (
            <section
              aria-labelledby={`${headingId}-downgrade-heading`}
              className="rounded-panel border border-warn-border bg-surface-2 p-4"
            >
              <div className="flex items-start gap-sm text-warn">
                <ShieldAlert aria-hidden="true" className="mt-0.5 shrink-0" size={19} />
                <div>
                  <h2 id={`${headingId}-downgrade-heading`} className="m-0 text-title font-semibold text-fg">
                    {failure.title}
                  </h2>
                  <p className="mt-1 text-ui leading-base text-muted">{failure.guidance}</p>
                </div>
              </div>
              <p className="mt-3 break-words text-ui leading-base text-warn" role="alert">
                {failure.message}
              </p>
              <Button
                className="mt-3 min-h-[44px] w-full justify-center"
                onClick={() => {
                  editModel(failure.suggestedModel ?? oneMillionVariant(model || currentModel));
                  // The form stayed mounted while the question was asked: its Model box is drawn again for the model that was put in it.
                  setSuggestedModelTakes(count => count + 1);
                }}
                type="button"
                variant="primary"
              >
                Use {failure.suggestedModel ? <span className="mono">{failure.suggestedModel}</span> : 'the 1M kind'}{' '}
                instead
              </Button>
              <label className="mt-3 flex min-h-[52px] items-start gap-sm rounded-panel border border-warn-border p-panel text-ui text-fg">
                <input
                  checked={downgradeAcknowledged}
                  className="mt-1 h-4 w-4 shrink-0"
                  onChange={event => setDowngradeAcknowledged(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  I understand this ferret may permanently outgrow the smaller window and become unrecoverable.
                </span>
              </label>
            </section>
          ) : null}

          <div className="flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
            <Button
              className="min-h-[44px]"
              onClick={() => {
                setFailure(null);
                setDowngradeAcknowledged(false);
                setPhase('form');
              }}
              type="button"
            >
              Back
            </Button>
            <ActionButton
              className="min-h-[44px]"
              disabled={!downgradeAcknowledged}
              onAction={() => performMove(true)}
              variant="danger"
            >
              Move with smaller window
            </ActionButton>
          </div>
        </div>
      </div>
    );

  return (
    <>
      {other}
      <div className={phase === 'form' ? 'contents' : undefined} hidden={phase !== 'form'} inert={phase !== 'form'}>
        {formView}
      </div>
    </>
  );
}

const commandsOf = (count: number): string => (count === 1 ? 'a command' : `${count} commands`);
const jobsOf = (count: number): string => (count === 1 ? 'a job' : `${count} jobs`);

/** "git clone", "git clone and make", "3 commands": the commands moving now ends, named while there are two or fewer. */
const namedEnds = (labels: readonly string[]): string =>
  labels.length <= 2 ? labels.join(' and ') : `${labels.length} commands`;

interface RunningCommandCardProps {
  readonly card: MoveCard;
  /** The daemon's own account of the refusal, kept under Details. */
  readonly details: string;
  readonly refusal: MoveRefusal | undefined;
  readonly ferretName: string;
  readonly from: string;
  readonly to: string;
  readonly toModel: string | undefined;
  readonly onMoveNow: () => Promise<void>;
  readonly onBack: () => void;
  readonly write: ClipboardWriter;
}

/**
 * What a refused move says: ONE calm card (no red, no shield). Which ferret, from login to login in one line, at most
 * three commands each with what becomes of it, one sentence, and the two presses. Whole commands, numbers and the
 * daemon's own inventory sit folded under Details, where they can be copied.
 */
function RunningCommandCard({
  card,
  details,
  refusal,
  ferretName,
  from,
  to,
  toModel,
  onMoveNow,
  onBack,
  write,
}: RunningCommandCardProps) {
  const headingId = useId().replace(/:/gu, '');
  // The heading counts what ends; a real `fy job` goes on, so it is named in the sentence and not counted as a command.
  const ends = card.commands.filter(command => command.fate === 'ends');
  const goesOn = card.commands.length - ends.length;
  const heading = card.unreadable
    ? card.midTurn
      ? `${ferretName} is in the middle of a turn`
      : `${ferretName} may still be running something`
    : ends.length === 0
      ? `${ferretName} is still running ${jobsOf(goesOn)}`
      : `${ferretName} is still running ${commandsOf(ends.length)}`;
  const goesOnWords = goesOn === 0 ? '' : goesOn === 1 ? ' The job goes on.' : ` The ${goesOn} jobs go on.`;
  const more =
    card.partlyUnreadable && !card.unreadable ? ' There may be more: Ferretry could not check everything.' : '';
  const sentence = card.unreadable
    ? card.midTurn
      ? `Moving now interrupts it, and anything it runs ends. ${ferretName} is told. Ferretry could not check what it runs.`
      : `Ferretry could not check what it runs. Moving now ends anything it runs, and ${ferretName} is told that.`
    : ends.length === 0
      ? `Nothing it runs would end.${goesOnWords}${more} ${ferretName} is told about the move.`
      : `Moving now ends ${namedEnds(ends.map(command => command.label))}.${goesOnWords}${more} ${ferretName} is told what was cut.`;
  const helpers = refusal?.restartsWithCli ?? 0;
  return (
    <section
      aria-labelledby={headingId}
      className="min-w-0 rounded-panel border border-border bg-surface-2 p-4"
      data-move-running=""
    >
      <h2 id={headingId} className="m-0 break-words text-title font-semibold text-fg">
        {heading}
      </h2>
      <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-sm text-ui text-muted" data-move-route="">
        <span className="mono break-all">{from === '' ? 'unknown login' : from}</span>
        <ArrowRight aria-hidden="true" className="shrink-0 text-accent" size={15} />
        <span className="mono break-all font-semibold text-fg">{to}</span>
        {toModel === undefined ? null : <span className="mono break-all">{toModel}</span>}
      </p>
      {card.shown.length === 0 ? null : (
        <ul className="m-0 mt-3 grid list-none gap-1.5 p-0" data-move-commands="">
          {card.shown.map((command, index) => (
            // The daemon lists items in a fixed order and nothing reorders them, so position is identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: stable, append-free list
            <li className="flex min-w-0 items-baseline gap-sm text-ui" data-fate={command.fate} key={index}>
              <span className="mono min-w-0 break-words text-fg">{command.label}</span>
              {command.age === undefined ? null : <span className="shrink-0 text-muted">{command.age}</span>}
              <span className={`ml-auto shrink-0 ${command.fate === 'goes-on' ? 'text-ok' : 'text-muted'}`}>
                {command.fate === 'goes-on' ? 'goes on' : 'ends'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {card.hidden === 0 ? null : (
        <p className="m-0 mt-1.5 text-meta text-muted">and {card.hidden} more, under Details</p>
      )}
      <p className="m-0 mt-3 text-ui leading-base text-fg" data-move-sentence="">
        {sentence}
      </p>
      <details className="group mt-3" data-move-details="">
        <summary className="flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-1.5 text-ui font-medium text-fg-soft hover:text-fg [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="shrink-0 text-muted group-open:rotate-90" size={16} />
          Details
        </summary>
        <div className="grid gap-2 pb-1">
          {card.commands.map((command, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: stable, append-free list
            <div className="flex min-w-0 items-center gap-1" key={index}>
              <code className="mono min-w-0 flex-1 break-all text-meta text-fg">{command.whole}</code>
              <CopyButton label={`Copy ${command.label}`} text={command.whole} write={write} />
            </div>
          ))}
          {refusal === undefined ? null : (
            <p className="m-0 text-meta text-muted">
              {refusal.status}, turn {refusal.turn}
              {helpers === 0
                ? ''
                : `; ${helpers} helper process${helpers === 1 ? '' : 'es'} of its own restart with it`}
            </p>
          )}
          <pre className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-panel border border-border bg-code-bg p-panel text-code leading-base text-code-fg">
            {details}
          </pre>
        </div>
      </details>
      <div className="mt-3 flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
        <Button className="min-h-[44px]" onClick={onBack} type="button">
          Back
        </Button>
        <ActionButton className="min-h-[44px]" onAction={onMoveNow} variant="primary">
          Move now
        </ActionButton>
      </div>
    </section>
  );
}
