/**
 * Change model or account: the move of a ferret onto another account or model of ITS OWN CLI, guarded by the
 * daemon's in-operation preflight. There is deliberately no browser-side classifier here: the move route inspects
 * immediately before it writes and refuses what the ferret is running without changing it. The page then says, in one
 * calm card, what runs and what moving now would end, and "Move now" is the person's deliberate press past it: the
 * same `forceInflight` as Restart's "Restart anyway", which the daemon journals and tells the ferret about.
 *
 * The runtime field is the slot `ferrets.move-account`; this form owns the typed wrapper, the model box and the
 * request identity of the move.
 */

import { browserClipboardWriter, type ClipboardWriter, CopyButton, Spinner } from '@ferretry/app/ui';
import { AlertOctagon, AlertTriangle, ArrowRight, ChevronRight, RefreshCw, ShieldAlert } from 'lucide-react';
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

type MovePhase = 'form' | 'confirm' | 'submitting' | 'downgrade' | 'refused';

const readableNumber = (value: number): string => new Intl.NumberFormat().format(value);

const NO_MODELS: readonly string[] = Object.freeze([]);

/**
 * THE ONE THING A CHOSEN ACCOUNT MAY DO TO THE MODEL BOX: SUGGEST. It may not write. Blank means "this account's own
 * default", the daemon resolves that itself, and typing the default in would turn it into a pin the reader never
 * asked for. The wrapper text must still agree with the chosen account: in a control whose typed value is its output,
 * a reader who typed over the wrapper has changed the answer. Unavailable models are left out: the manifest has
 * already said they cannot serve.
 */
const chosenAccountModels = (chosen: ChosenFerretAccount | null, agent: string): readonly string[] =>
  chosen === null || chosen.wrapper !== agent.trim()
    ? NO_MODELS
    : chosen.models.filter(model => model.available).map(model => model.id);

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
  const agentHelpId = useId().replace(/:/gu, '');
  const agentFieldId = `${headingId}-agent`;
  const modelId = useId().replace(/:/gu, '');
  const modelListId = useId().replace(/:/gu, '');
  const currentAgent = summary.runtime ?? '';
  const currentModel = (summary.model ?? '').trim();
  const [agent, setAgent] = useState(currentAgent);
  const [model, setModel] = useState(currentModel);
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
  const canReview = target !== null && hasRuntimeChange && !context.conversationTooLarge;
  // The chosen account's models lead, because they are the ones the reader has just given this daemon's word for; the
  // current model's own variants stay, because moving account and keeping the window is the common move.
  const suggestions = useMemo(
    () => [...new Set([...chosenAccountModels(chosenAccount, agent), ...moveModelSuggestions(currentModel)])],
    [chosenAccount, agent, currentModel],
  );
  const terminal = summary.state === 'stopped';
  const busy = summary.state === 'working' || summary.state === 'starting';

  const editAgent = (next: string): void => {
    setAgent(next);
    // The chosen account is deliberately NOT cleared here: `chosenAccountModels` already refuses to offer it once
    // the text disagrees, and clearing it would additionally lose the choice when a reader types the same wrapper back.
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

  const review = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canReview) return;
    setFailure(null);
    setPhase('confirm');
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
    // One id per logical target. A repeated confirmation of the SAME target reuses it, so the daemon recognises the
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
      if (next.kind === 'context-downgrade' && !allowContextDowngrade) setPhase('downgrade');
      else if (next.kind === 'preflight-refused') setPhase('refused');
      else setPhase('confirm');
    } finally {
      if (liveIdentity.current === submitted) submitLock.current = false;
    }
  };

  // One sentence, two fields. It is the target of `aria-describedby` either way, so a reader hears the same account it
  // names whichever control they are standing in.
  const accountName = (wrapper: string, className?: string): ReactNode => (
    <span className={`mono ${className ?? ''}`.trim()}>{wrapper === '' ? 'unknown account' : wrapper}</span>
  );
  const agentHelp = (
    <span id={agentHelpId} className="text-meta leading-base text-muted">
      Current account: {accountName(currentAgent)}. Moving to the other CLI is its own choice above: Claude and Codex
      cannot resume each other’s conversation format.
    </span>
  );

  if (phase === 'submitting') {
    return (
      <div
        className="flex min-h-[240px] flex-1 flex-col items-center justify-center gap-3 px-panel pb-6 text-center"
        data-move-submitting=""
        role="status"
      >
        <Spinner size={28} wait />
        <p className="m-0 text-title font-semibold text-fg">
          Moving — running the safety gate, stopping the old pane and relaunching…
        </p>
        <p className="m-0 max-w-xl text-ui leading-base text-muted">
          Keep this page open. A large conversation can take tens of seconds to resume.
        </p>
      </div>
    );
  }

  if (phase === 'form') {
    return (
      <form className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-5" noValidate onSubmit={review}>
        <div className="mx-auto grid w-full max-w-2xl gap-5 py-4">
          <section aria-labelledby={`${headingId}-account-heading`}>
            <h2 id={`${headingId}-account-heading`} className="m-0 text-ui font-semibold text-fg">
              Target account
            </h2>
            <p className="mt-1 text-meta leading-base text-muted">
              Only this daemon’s {harnessProductName(summary.harness)} accounts are offered. A wrapper it has never
              published is still submitted exactly as typed — the daemon is the thing that accepts or refuses one.
            </p>
            {/* Not a wrapping `<label>`: the rows are inside this control, and a click on one inside a label would
                be re-dispatched at the input and close the panel under the finger. */}
            <div className="mt-2 grid gap-1.5 text-ui text-fg">
              <span className="font-semibold" id={`${headingId}-agent-label`}>
                Agent wrapper
              </span>
              <AccountSlot
                fallbackLabel="Agent wrapper"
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
                      No account on this daemon can run this ferret’s CLI.
                    </p>
                  ),
                }}
                render={slot}
              />
              {agentHelp}
            </div>
          </section>

          <section aria-labelledby={`${headingId}-model-heading`}>
            <label id={`${headingId}-model-heading`} className="text-ui font-semibold text-fg" htmlFor={modelId}>
              Model
            </label>
            <input
              id={modelId}
              autoCapitalize="none"
              autoCorrect="off"
              className="kt-input mt-2 !min-h-[44px] w-full mono"
              list={modelListId}
              onChange={event => editModel(event.target.value)}
              placeholder={agent.trim() === currentAgent ? 'Enter a different model' : 'Use the account default'}
              spellCheck={false}
              value={model}
            />
            <datalist id={modelListId}>
              {suggestions.map(suggestion => (
                <option key={suggestion} value={suggestion} />
              ))}
            </datalist>
            <p className="mt-1 text-meta leading-base text-muted">
              Leave empty to use the account’s default model. Add <span className="mono">[1m]</span> for the
              million-token context variant.
            </p>

            {context.conversationTooLarge ? (
              <div
                className="mt-3 rounded-panel border border-err bg-surface-2 p-panel text-ui leading-base text-err"
                role="alert"
              >
                <div className="flex items-start gap-sm">
                  <AlertOctagon aria-hidden="true" className="mt-0.5 shrink-0" size={17} />
                  <span>
                    This conversation no longer fits that model’s window. Pick a <span className="mono">[1m]</span>{' '}
                    variant. The daemon refuses this even with a downgrade acknowledgement.
                  </span>
                </div>
              </div>
            ) : context.isDowngrade && context.currentWindow !== undefined && context.targetWindow !== undefined ? (
              <div className="mt-3 rounded-panel border border-warn-border bg-surface-2 p-panel">
                <div className="flex items-start gap-sm text-warn">
                  <ShieldAlert aria-hidden="true" className="mt-0.5 shrink-0" size={17} />
                  <p className="m-0 text-ui leading-base">
                    This appears to reduce the context window from {readableNumber(context.currentWindow)} to{' '}
                    {readableNumber(context.targetWindow)} tokens. The daemon will verify that and require a separate
                    acknowledgement before it proceeds.
                  </p>
                </div>
              </div>
            ) : context.windowUnknown ? (
              <p className="mt-2 text-meta leading-base text-muted" data-testid="move-window-unknown">
                Context window: unknown here. The daemon checks the real size before it moves anything, and asks you to
                accept the move when the new window is smaller or cannot be read.
              </p>
            ) : null}
          </section>

          <section aria-labelledby={`${headingId}-safety-heading`}>
            <h2 id={`${headingId}-safety-heading`} className="m-0 text-ui font-semibold text-fg">
              Move safety
            </h2>
            <p className="mt-1 text-meta leading-base text-muted">
              The daemon inspects the pane and process tree inside the move request, immediately before any write. A
              preview here would already be stale by the time the pane is replaced.
            </p>
            {/* `list-disc` is explicit: the preflight resets `list-style` on every `ul`, and these three statements
                are the page's whole account of the safety model — unmarked they read as one run-on paragraph. */}
            <ul className="mt-2 grid list-disc gap-2 pl-5 text-ui leading-base text-muted">
              <li>If the ferret is running a command, nothing changes until you press Move now.</li>
              <li>On success, the daemon writes the forensic report and hands it to the replacement agent.</li>
            </ul>
          </section>

          {!hasRuntimeChange && target !== null ? (
            <p className="m-0 text-ui leading-base text-warn" role="status">
              Choose another account or enter a different model. Relaunching the same account and model would only
              destroy the current pane.
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
            <Button className="min-h-[44px]" onClick={onCancel} type="button">
              Cancel
            </Button>
            <Button className="min-h-[44px]" disabled={!canReview} type="submit" variant="primary">
              Review move <ArrowRight aria-hidden="true" size={15} />
            </Button>
          </div>
        </div>
      </form>
    );
  }

  if (phase === 'refused' && failure) {
    return (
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
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-5">
      {/* `minmax(0, 1fr)`, not the grid's `auto` track: an auto track grows to its longest unbroken line — a daemon
          command, a job's argv — and on a phone that pushed the cards past the gutter. */}
      <div className="mx-auto grid w-full max-w-2xl grid-cols-[minmax(0,1fr)] gap-4 py-4">
        {phase === 'downgrade' && failure ? (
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
              onClick={() => editModel(failure.suggestedModel ?? oneMillionVariant(model || currentModel))}
              type="button"
              variant="primary"
            >
              Use {failure.suggestedModel ? <span className="mono">{failure.suggestedModel}</span> : 'a 1M model'}{' '}
              instead
            </Button>
            <label className="mt-3 flex min-h-[52px] items-start gap-sm rounded-panel border border-warn-border p-panel text-ui text-fg">
              <input
                checked={downgradeAcknowledged}
                className="mt-1 h-4 w-4 shrink-0"
                onChange={event => setDowngradeAcknowledged(event.target.checked)}
                type="checkbox"
              />
              <span>I understand this ferret may permanently outgrow the smaller window and become unrecoverable.</span>
            </label>
          </section>
        ) : (
          <section
            aria-labelledby={`${headingId}-confirm-heading`}
            className="rounded-panel border border-warn-border bg-surface-2 p-4"
          >
            <div className="flex items-start gap-sm text-warn">
              <AlertTriangle aria-hidden="true" className="mt-0.5 shrink-0" size={19} />
              <div>
                <h2 id={`${headingId}-confirm-heading`} className="m-0 text-title font-semibold text-fg">
                  This is a destructive relaunch
                </h2>
                <p className="mt-1 text-ui leading-base text-muted">
                  {terminal
                    ? `This will relaunch the stopped ferret under ${target?.agent ?? agent}.`
                    : `Moving relaunches this ferret under ${target?.agent ?? agent}. The daemon will refuse if the current turn cannot be interrupted safely.`}
                </p>
              </div>
            </div>
          </section>
        )}

        <section aria-labelledby={`${headingId}-target-heading`}>
          <h2 id={`${headingId}-target-heading`} className="m-0 text-ui font-semibold text-fg">
            Requested runtime
          </h2>
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-sm rounded-panel border border-border bg-surface-2 p-panel text-ui">
            {accountName(currentAgent, 'text-muted')}
            <ArrowRight aria-hidden="true" className="shrink-0 text-accent" size={15} />
            {accountName(target?.agent ?? agent.trim(), 'font-semibold text-fg')}
            <span className="mono break-all text-muted">{target?.model ?? 'account default'}</span>
          </div>
        </section>

        {busy ? (
          <div
            className="flex items-center gap-sm rounded-panel border border-warn bg-surface-2 p-panel text-ui font-semibold text-warn"
            role="alert"
          >
            <RefreshCw aria-hidden="true" className="shrink-0" size={17} />
            This ferret is working right now. The daemon’s preflight decides whether it can be interrupted.
          </div>
        ) : null}

        {phase === 'confirm' && failure ? (
          <div className="rounded-panel border border-err bg-surface-2 p-4" role="alert">
            <h2 className="m-0 text-title font-semibold text-fg">{failure.title}</h2>
            <p className="mt-2 break-words text-ui leading-base text-err">{failure.message}</p>
            <p className="mt-2 text-ui leading-base text-muted">{failure.guidance}</p>
          </div>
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
            disabled={phase === 'downgrade' && !downgradeAcknowledged}
            onAction={() => performMove(phase === 'downgrade')}
            variant="danger"
          >
            {phase === 'downgrade'
              ? 'Move with smaller window'
              : terminal
                ? 'Relaunch on selected runtime'
                : 'Move and relaunch'}
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

const commandsOf = (count: number): string => (count === 1 ? 'a command' : `${count} commands`);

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
  const heading = card.unreadable
    ? `${ferretName} may still be running something`
    : `${ferretName} is still running ${commandsOf(card.commands.length)}`;
  const sentence = card.unreadable
    ? `Ferretry could not check what it runs. Moving now ends anything it runs, and ${ferretName} is told that.`
    : card.ending === 0
      ? `Nothing it runs would end. ${ferretName} is told about the move.`
      : `Moving now ends ${card.ending === 1 ? 'it' : 'them'}, and ${ferretName} is told what was cut.`;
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
