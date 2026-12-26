/**
 * THE PAGES OF EXPRESS, drawn in the one step frame (`StepPageFrame`): the frame owns the ferret, the bar, Back and the one filled button;
 * a page here is its body. Choices are the shared painted cards and lists (`.fy-cc__card`, `.fy-cl__list`) as real buttons: a press IS the
 * answer, so these pages have no Next to find. Nothing here calls the machine; every act is handed in.
 */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import { Button, Spinner } from '@ferretry/app/ui';
import { Check, ChevronRight, ExternalLink, Lock, SlidersHorizontal, TriangleAlert, Zap } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useId, useRef, useState } from 'react';
import { withWalkedSteps } from '../setup-flow/walked-steps.ts';
import {
  type ExpressTool,
  type Have,
  KEYS,
  KEYS_RUN_LINE,
  TILES,
  STAGES,
  type Task,
  toolName,
  refusedWords,
  toolLine,
} from './express-model.ts';
import { KeyField, type KeyFieldHandle } from './key-field.tsx';

const progressAt = (stage: number): StepProgressProps => ({
  segments: STAGES.map(label => ({ id: label, label })),
  current: STAGES[stage - 1] ?? STAGES[0],
  step: stage,
  of: STAGES.length,
  pages: true,
  ...(STAGES[stage] === undefined ? {} : { nextLabel: STAGES[stage] }),
});

const NO_NEXT = { label: 'Next', hidden: true } as const;

/** One choice as a card that goes on when it is pressed. */
function Go({
  id,
  icon,
  title,
  line,
  extra,
  pill,
  onPress,
}: {
  readonly id: string;
  readonly icon?: ReactNode;
  readonly title: string;
  readonly line: string;
  /** A second line, only when there is something to say (what Express installs). */
  readonly extra?: string | undefined;
  readonly pill?: string;
  readonly onPress: () => void;
}): ReactNode {
  return (
    <button type="button" className="fy-cc__card fy-ex-go" data-express-go={id} onClick={onPress}>
      {icon === undefined ? null : (
        <span className="fy-cc__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="fy-ex-go__text">
        <span className="fy-ex-go__title">
          {title}
          {pill === undefined ? null : (
            <span className="fy-cl__pill" data-badge="">
              {pill}
            </span>
          )}
        </span>
        <span className="fy-cc__line">{line}</span>
        {extra === undefined ? null : (
          <span className="fy-cc__line fy-ex-go__extra" data-express-tools-line="">
            {extra}
          </span>
        )}
      </span>
      <ChevronRight className="fy-ex-go__arrow" size={20} aria-hidden="true" />
    </button>
  );
}

/** The login an earlier try had to leave on the computer, if any: every page of Express says it under its content. */
export const LeftBehind = createContext<string | undefined>(undefined);

/** The labels of the /start steps already walked, drawn in front of Express's own bar (empty: the bar is Express's three alone). */
export const WalkedBefore = createContext<readonly string[]>([]);

/** The quiet line under the first line of a page while programs install ("tmux, git and Chrome are installing. You can go on."): the pages after the first question say it. */
export const ToolsNote = createContext<string | undefined>(undefined);

export function Page(props: Parameters<typeof StepPageFrame>[0]): ReactNode {
  const login = useContext(LeftBehind);
  const installing = useContext(ToolsNote);
  const progress = withWalkedSteps(props.progress, useContext(WalkedBefore));
  const note =
    login === undefined ? (
      props.note
    ) : (
      <p role="status" className="m-0 text-cell leading-base text-muted" data-express-left={login}>
        The login {login} is still on this computer. You can remove it under Accounts.
      </p>
    );
  return (
    <StepPageFrame
      {...props}
      {...(progress === undefined ? {} : { progress })}
      {...(note === undefined ? {} : { note })}
    >
      {installing === undefined ? null : (
        <p role="status" className="fy-ex-small" data-express-installing="">
          {installing}
        </p>
      )}
      {props.children}
    </StepPageFrame>
  );
}

/** The first question, and the one page of Express that can be put off: after it, Back is the way out. */
export function StartPage({
  machine,
  toolsLine,
  refused,
  onExpress,
  onAdvanced,
  onSkip,
}: {
  readonly machine: string | undefined;
  /** What a press on Express would install ("Installs tmux, git and Chrome. ..."); nothing when nothing is missing. */
  readonly toolsLine?: string | undefined;
  /** The press that would install them was refused: the sentence stands under the cards. */
  readonly refused?: string | undefined;
  readonly onExpress: () => void;
  readonly onAdvanced: () => void;
  readonly onSkip: () => void;
}): ReactNode {
  return (
    <Page
      title="Express or Advanced?"
      {...(machine === undefined ? {} : { line: `Connected to ${machine}.` })}
      page="express.start"
      pose="wave"
      next={NO_NEXT}
      later={{ means: 'You can do this later in Settings.', onClick: onSkip }}
    >
      <div className="fy-ex-stack">
        <Go
          id="express"
          icon={<Zap size={22} />}
          title="Express"
          pill="Recommended"
          line="Tell us one thing you have. We do the rest."
          extra={toolsLine}
          onPress={onExpress}
        />
        <Go
          id="advanced"
          icon={<SlidersHorizontal size={22} />}
          title="Advanced"
          line="Choose the programs, logins and permissions yourself."
          onPress={onAdvanced}
        />
        {refused === undefined ? null : (
          <p role="alert" className="fy-ex-said m-0" data-tone="err" data-express-refused="">
            {refused}
          </p>
        )}
      </div>
    </Page>
  );
}

/** The one thing Express asks. */
export function HavePage({
  onBack,
  onPick,
  onAgent,
  onElse,
}: {
  readonly onBack: () => void;
  /** None of these: the Advanced way can take any of them. */
  readonly onElse: () => void;
  readonly onPick: (have: Have) => void;
  /** An account of a coding agent Express does not sign in to: the Advanced way, with this agent picked. */
  readonly onAgent: (agent: string) => void;
}): ReactNode {
  return (
    <Page
      title="What do you have?"
      line="Pick one. You can add more later."
      page="express.have"
      pose="sit"
      progress={progressAt(1)}
      back={{ onClick: onBack }}
      next={NO_NEXT}
    >
      <div className="fy-ex-stack fy-ex-choices">
        <div className="fy-ex-picks">
          {TILES.map(tile => (
            <button
              key={tile.id}
              type="button"
              className="fy-cc__card fy-ex-pick"
              data-express-go={tile.id}
              onClick={() => ('have' in tile ? onPick(tile.have) : onAgent(tile.agent))}
            >
              <span className="fy-ex-go__title">{tile.name}</span>
              <span className="fy-cc__line">{tile.line}</span>
            </button>
          ))}
        </div>
        <section className="fy-ex-keys" aria-labelledby="fy-ex-keys">
          <h2 id="fy-ex-keys" className="fy-ex-heading">
            Or a key from
          </h2>
          <div className="fy-ex-tiles">
            {KEYS.map(have => (
              <button
                key={have.id}
                type="button"
                className="fy-cc__card fy-ex-tile"
                data-express-go={have.id}
                onClick={() => onPick(have)}
              >
                {have.name}
              </button>
            ))}
          </div>
          <p className="fy-ex-small" data-express-runs="">
            {KEYS_RUN_LINE}
          </p>
          <Go
            id="else"
            title="Something else"
            line="Your own address, Ollama, Copilot, Vercel and more"
            onPress={onElse}
          />
        </section>
      </div>
    </Page>
  );
}

/** Which tool runs it, in one line; Change opens the others in place. */
function ToolLine({
  have,
  tool,
  installed,
  locked = false,
  onOpen,
  onTool,
}: {
  readonly have: Have;
  readonly tool: ExpressTool;
  readonly installed: boolean | undefined;
  /** The key is being asked about: Change stays where it is and waits. */
  readonly locked?: boolean;
  readonly onOpen?: () => void;
  readonly onTool?: (tool: ExpressTool) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const group = useId();
  return (
    <div className="fy-ex-tool" data-express-tool={tool}>
      <p className="fy-ex-small">
        {toolLine(have, tool, installed)}{' '}
        {onTool === undefined || have.tools.length < 2 ? null : (
          <button
            type="button"
            className="fy-inline-action"
            aria-expanded={open}
            data-express-change=""
            disabled={locked}
            onClick={() => {
              setOpen(now => !now);
              onOpen?.();
            }}
          >
            Change
          </button>
        )}
      </p>
      {open && !locked && onTool !== undefined ? (
        <fieldset className="fy-ex-tools">
          <legend className="sr-only">Which program should use it?</legend>
          {have.tools.map(each => (
            <label key={each} className="fy-ex-radio">
              <input
                type="radio"
                name={group}
                checked={each === tool}
                onChange={() => onTool(each)}
                data-express-tool-pick={each}
              />
              {toolName(each)}
            </label>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}

/** Where a plan's sign-in stands. `open`: its page can be opened; `opened`: it was, and one thing comes back. */
export type PlanState =
  | { readonly kind: 'asked' }
  | { readonly kind: 'getting-ready'; readonly words: string }
  | { readonly kind: 'open'; readonly url: string; readonly opened: boolean; readonly rejected: boolean }
  | { readonly kind: 'checking'; readonly url: string };

/** What each sign-in gives back, in the person's words. */
const BRING_BACK: Readonly<
  Record<string, { readonly steps: readonly [string, string]; readonly label: string; readonly hint: string }>
> = {
  claude: {
    steps: ['Open Claude and press Authorize.', 'Copy the code it shows. Paste it here.'],
    label: 'Code from Claude',
    hint: 'Paste the code here',
  },
  chatgpt: {
    steps: [
      'Open ChatGPT and sign in.',
      'The page it ends on does not load. That is right. Copy its address and paste it here.',
    ],
    label: 'Address from ChatGPT',
    hint: 'Paste the address here',
  },
};

/** A plan: one page to open, one thing to bring back; or the way to a key. */
export function PlanPage({
  have,
  installed,
  state,
  problem,
  onBack,
  onSignIn,
  onOpen,
  onCode,
  onKey,
}: {
  readonly have: Have;
  readonly installed: boolean | undefined;
  readonly state: PlanState;
  readonly problem: string | undefined;
  readonly onBack: () => void;
  readonly onSignIn: () => void;
  readonly onOpen: () => void;
  /** Takes what came back: read once from the field, by the act that sends it. */
  readonly onCode: (read: () => string) => void;
  readonly onKey: () => void;
}): ReactNode {
  const tool = have.plan?.tool ?? have.tools[0];
  const said = useId();
  const [filled, setFilled] = useState(false);
  const field = useRef<KeyFieldHandle | null>(null);
  const take = useCallback((): void => {
    if (state.kind === 'open') onCode(() => field.current?.read() ?? '');
  }, [onCode, state.kind]);
  const back = BRING_BACK[have.id];
  const started = state.kind === 'open' || state.kind === 'checking';
  const wrong = problem !== undefined || (state.kind === 'open' && state.rejected);
  const next =
    state.kind === 'asked'
      ? { label: `Sign in to ${have.name}`, onClick: onSignIn }
      : state.kind === 'getting-ready'
        ? { label: `Sign in to ${have.name}`, busy: true }
        : state.kind === 'open' && !state.opened
          ? { label: `Open ${have.name}`, onClick: onOpen }
          : { label: 'Continue', busy: state.kind === 'checking', disabled: !filled, onClick: take };
  return (
    <Page
      title={`Sign in to ${have.name}`}
      {...(started ? {} : { line: have.id === 'claude' ? 'For a Pro or Max plan.' : 'For a Plus or Pro plan.' })}
      page={`express.plan.${have.id}`}
      pose={wrong ? 'worried' : 'sit'}
      progress={progressAt(2)}
      back={{ onClick: onBack }}
      next={next}
    >
      <div className="fy-ex-stack">
        {started && back !== undefined ? (
          <>
            <ol className="fy-ex-steps">
              <li data-done={state.kind === 'checking' || state.opened ? '' : undefined}>
                <span>
                  {back.steps[0]}
                  {state.kind === 'open' && state.opened ? (
                    <>
                      {' '}
                      <button type="button" className="fy-inline-action" onClick={onOpen}>
                        Open again
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
              <li>
                <span>{back.steps[1]}</span>
              </li>
            </ol>
            <KeyField
              label={back.label}
              placeholder={back.hint}
              invalid={wrong}
              busy={state.kind === 'checking'}
              describedBy={said}
              onKey={take}
              onFilled={setFilled}
              handle={field}
            />
            <div id={said} className="fy-ex-under" aria-live="polite">
              {state.kind === 'checking' ? (
                <p className="fy-ex-said">
                  <Spinner size={18} />
                  <span>Asking {have.name}…</span>
                </p>
              ) : state.rejected && problem === undefined ? (
                <Problem words={`${have.name} did not accept that. Open it again and copy all of the new code.`} />
              ) : null}
            </div>
          </>
        ) : null}
        {problem === undefined ? null : <Problem words={problem} />}
        {started ? null : (
          <>
            {state.kind === 'getting-ready' ? (
              <p className="fy-ex-said" role="status">
                <Spinner size={18} />
                <span>{state.words}</span>
              </p>
            ) : (
              <ToolLine have={have} tool={tool} installed={installed} />
            )}
            <p className="fy-ex-small">
              <button type="button" className="fy-inline-action" data-express-use-key="" onClick={onKey}>
                I have an API key instead
              </button>
            </p>
          </>
        )}
      </div>
    </Page>
  );
}

export type KeyState =
  | { readonly kind: 'asked' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'works'; readonly left: string | undefined }
  | { readonly kind: 'refused' }
  | { readonly kind: 'failed'; readonly words: string };

function Problem({ words, onRetry }: { readonly words: string; readonly onRetry?: () => void }): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p role="alert" className="fy-ex-said" data-tone="err" data-express-problem="">
        <TriangleAlert size={20} aria-hidden="true" />
        <span>{words}</span>
      </p>
      {onRetry === undefined ? null : (
        <div>
          <Button variant="primary" onClick={onRetry} data-express-retry="">
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

/** The key page: one field, and what the provider said about the key right under it. */
export function KeyPage({
  have,
  tool,
  installed,
  state,
  machine,
  switchedFrom,
  onBack,
  onTool,
  onKey,
  onHold,
  onContinue,
}: {
  readonly have: Have;
  readonly tool: ExpressTool;
  readonly installed: boolean | undefined;
  readonly state: KeyState;
  readonly machine: string | undefined;
  /** The key was plainly another company's than the one picked: the name that was picked. */
  readonly switchedFrom: string | undefined;
  readonly onBack: () => void;
  /** Another tool was picked. A key that already works is asked about again, for that tool. */
  readonly onTool: (tool: ExpressTool, read: () => string) => void;
  /** Change was pressed on a key that works: the page no longer goes on by itself. */
  readonly onHold: () => void;
  /** Goes on now, when the key works. */
  readonly onContinue: () => void;
  /** Takes the key: read once from the field, by the act that sends it. */
  readonly onKey: (read: () => string) => void;
}): ReactNode {
  const said = useId();
  const [filled, setFilled] = useState(false);
  const field = useRef<KeyFieldHandle | null>(null);
  const settled = state.kind === 'checking' || state.kind === 'works';
  const take = useCallback((): void => {
    if (!settled) onKey(() => field.current?.read() ?? '');
  }, [onKey, settled]);
  const wrong = state.kind === 'refused' || state.kind === 'failed';
  return (
    <Page
      title={state.kind === 'works' ? 'Your key works' : `Paste your ${have.keyOf} key`}
      page={`express.key.${have.id}`}
      pose={wrong ? 'worried' : state.kind === 'works' ? 'cheer' : state.kind === 'checking' ? 'think' : 'sit'}
      progress={progressAt(2)}
      back={{ onClick: onBack, disabled: state.kind === 'checking' }}
      next={{
        label: 'Continue',
        disabled: state.kind !== 'works' && !filled,
        busy: state.kind === 'checking',
        onClick: state.kind === 'works' ? onContinue : take,
      }}
    >
      <div className="fy-ex-stack">
        <KeyField
          label={`${have.keyOf} key`}
          invalid={state.kind === 'refused'}
          busy={settled}
          describedBy={said}
          onKey={take}
          onFilled={setFilled}
          handle={field}
        />
        <div id={said} className="fy-ex-under" aria-live="polite">
          {state.kind === 'checking' ? (
            <p className="fy-ex-said">
              <Spinner size={18} />
              <span>Asking {have.keyOf}…</span>
            </p>
          ) : state.kind === 'works' ? (
            <p className="fy-ex-said" data-tone="ok" data-express-works="">
              <Check size={20} aria-hidden="true" />
              <span>
                {have.keyOf} accepts it.{state.left === undefined ? '' : ` ${state.left}.`}
              </span>
            </p>
          ) : state.kind === 'refused' ? (
            <Problem words={refusedWords(have)} />
          ) : state.kind === 'failed' ? (
            <Problem words={state.words} />
          ) : (
            <p className="fy-ex-small">
              <Lock size={16} aria-hidden="true" /> Kept in the secret store
              {machine === undefined ? '' : ` on ${machine}`}. Sent only to {have.keyOf}.
            </p>
          )}
          {switchedFrom === undefined ? null : (
            <p className="fy-ex-small" data-express-switched="">
              This is {have.keyOf === 'OpenAI' || have.keyOf === 'OpenRouter' ? 'an' : 'a'} {have.keyOf} key, not one
              from {switchedFrom}, so we use {have.name}.
            </p>
          )}
        </div>
        <ToolLine
          have={have}
          tool={tool}
          installed={installed}
          locked={state.kind === 'checking'}
          onOpen={onHold}
          onTool={picked => onTool(picked, () => field.current?.read() ?? '')}
        />
        {state.kind === 'works' ? null : (
          <p className="fy-ex-small">
            <a
              className="fy-inline-action"
              href={have.keyPage}
              target="_blank"
              rel="noreferrer noopener"
              data-express-key-page=""
            >
              Get a {have.keyKind === undefined ? 'key' : `${have.keyKind} key`} from {have.keyOf}{' '}
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          </p>
        )}
      </div>
    </Page>
  );
}

/** The list that fills in while Express works. */
function Tasks({ tasks }: { readonly tasks: readonly Task[] }): ReactNode {
  return (
    <ol className="fy-ex-tasks" data-express-tasks="">
      {tasks.map(task => (
        <li key={task.id} data-state={task.state}>
          <span className="fy-ex-tasks__mark" aria-hidden="true">
            {task.state === 'done' ? (
              <Check size={16} />
            ) : task.state === 'now' ? (
              <Spinner size={18} />
            ) : task.state === 'failed' ? (
              <TriangleAlert size={16} />
            ) : null}
          </span>
          <span>{task.words}</span>
        </li>
      ))}
    </ol>
  );
}

/** Something the person may do after the first answer: never before it. */
export interface Offer {
  readonly id: string;
  readonly title: string;
  readonly line: string;
  readonly onPress: () => void;
}

/** The last page: it works by itself, then shows the first real answer. */
export function ReadyPage({
  have,
  tasks,
  problem,
  answer,
  ferret,
  offers,
  notes,
  onBack,
  onRetry,
  onStart,
  onMore,
}: {
  readonly have: Have;
  readonly tasks: readonly Task[];
  readonly problem: string | undefined;
  /** The ferret's own first words, once it said them. */
  readonly answer: string | undefined;
  /** The name of the ferret that answered. */
  readonly ferret: string | undefined;
  readonly offers: readonly Offer[];
  /** Quiet lines of the end page: what still installs behind the answer, what did not install and where to try again. */
  readonly notes?: readonly string[];
  readonly onBack: () => void;
  readonly onRetry: () => void;
  readonly onStart: () => void;
  readonly onMore: () => void;
}): ReactNode {
  const works = answer !== undefined;
  return (
    <Page
      title={works ? `${have.name} works` : problem === undefined ? 'Getting your first ferret' : 'That did not work'}
      {...(works && ferret !== undefined ? { line: `${ferret}, your first ferret, just answered.` } : {})}
      page={works ? 'express.done' : 'express.ready'}
      covered={!works && problem === undefined}
      pose={works ? 'cheer' : problem === undefined ? 'think' : 'worried'}
      progress={progressAt(3)}
      {...(works ? {} : { back: { onClick: onBack, disabled: problem === undefined } })}
      next={works ? { label: 'Start', onClick: onStart } : NO_NEXT}
    >
      <div className="fy-ex-stack">
        {works ? (
          <blockquote className="fy-cl__list fy-ex-answer" data-express-answer="">
            {answer}
          </blockquote>
        ) : (
          <Tasks tasks={tasks} />
        )}
        {problem === undefined || works ? null : <Problem words={problem} onRetry={onRetry} />}
        {(notes ?? []).map(note => (
          <p key={note} className="fy-ex-small" data-express-note="">
            {note}
          </p>
        ))}
        {works ? (
          <div>
            <Button variant="secondary" onClick={onMore} data-express-more="">
              Add another
            </Button>
          </div>
        ) : null}
        {works && offers.length > 0 ? (
          <section className="fy-ex-keys" aria-labelledby="fy-ex-offers">
            <h2 id="fy-ex-offers" className="fy-ex-heading">
              Any time you like
            </h2>
            <ul className="fy-cl__list fy-ex-offers">
              {offers.map(offer => (
                <li key={offer.id} className="fy-cl__item">
                  <button
                    type="button"
                    className="fy-cl__row fy-ex-offer"
                    onClick={offer.onPress}
                    data-express-offer={offer.id}
                  >
                    <span className="fy-ex-go__text">
                      <span className="fy-cl__title">{offer.title}</span>
                      <span className="fy-cl__value">{offer.line}</span>
                    </span>
                    <ChevronRight className="fy-ex-go__arrow" size={18} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Page>
  );
}
