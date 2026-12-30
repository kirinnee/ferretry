/**
 * THE PAGES OF EXPRESS, drawn in the one step frame (`StepPageFrame`): the frame owns the ferret, the bar, Back and the one filled button;
 * a page here is its body. Choices are the shared painted cards and lists (`.fy-cc__card`, `.fy-cl__list`) as real buttons: a press IS the
 * answer, so these pages have no Next to find. Nothing here calls the machine; every act is handed in.
 */
import { StepPageFrame, type StepProgressProps } from '@ferretry/app';
import {
  Button,
  type ClipboardWriter,
  type PasteKind,
  SentValue,
  SignInLine,
  Spinner,
  takenWords,
  useOneCode,
  type WindowOpener,
} from '@ferretry/app/ui';
import { Check, ChevronRight, ExternalLink, Lock, Minus, SlidersHorizontal, TriangleAlert, Zap } from 'lucide-react';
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
import { type FoundSetup, foundLine, foundTitle } from '../found-setup/found-setup.ts';
import { KeyField, type KeyFieldHandle } from './key-field.tsx';

export const progressAt = (stage: number): StepProgressProps => ({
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
  found,
  onShell,
}: {
  /** Nothing was found: a person whose Bedrock stands in their shell (which nobody reads) enters it. Absent while that is not known. */
  readonly onShell?: (() => void) | undefined;
  /** The person's own Claude Code already runs somewhere: that stands first, and one press takes it over. */
  readonly found?:
    | {
        readonly setup: FoundSetup;
        readonly taking: boolean;
        /** Why the last press took nothing over. */
        readonly problem: string | undefined;
        readonly onPress: () => void;
      }
    | undefined;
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
        {found === undefined ? null : (
          <Go
            id="found"
            icon={found.taking ? <Spinner /> : <Check size={22} />}
            title={foundTitle(found.setup)}
            pill="Found here"
            line={found.taking ? 'Taking it over…' : foundLine(found.setup)}
            onPress={found.onPress}
          />
        )}
        {found?.problem === undefined ? null : (
          <p role="alert" className="fy-ex-said m-0" data-tone="err" data-express-found-problem="">
            {found.problem}
          </p>
        )}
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
            {onShell === undefined ? null : (
              <>
                {' '}
                Do you use Bedrock from your shell?{' '}
                <button type="button" className="fy-inline-action" onClick={onShell} data-express-shell="">
                  Enter it here
                </button>
              </>
            )}
          </p>
          <Go
            id="else"
            title="Something else"
            line="OpenCode, Ferretry Free, Ferretry Strict, Ollama, Copilot and more"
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

/**
 * Where a plan's sign-in stands. `asked`: it waits for the person's press (the tool is to be installed, or no passkey-free start was
 * possible); `getting-ready`: it is being made; `open`: its page can be opened and one thing comes back; `checking`: that thing is
 * out; `accepted`: it was taken, both lines are ticked and Next is lit.
 */
export type PlanState =
  | { readonly kind: 'asked' }
  | { readonly kind: 'getting-ready'; readonly words: string; readonly installing: boolean }
  | {
      readonly kind: 'open';
      readonly url: string;
      readonly opened: boolean;
      readonly rejected: boolean;
      readonly expiresAt: number | undefined;
    }
  | { readonly kind: 'checking'; readonly url: string; readonly expiresAt: number | undefined }
  | { readonly kind: 'accepted' };

/** What each sign-in gives back, in the person's words. */
const BRING_BACK: Readonly<
  Record<
    string,
    {
      readonly steps: readonly [string, string];
      readonly label: string;
      readonly hint: string;
      readonly kind: PasteKind;
      readonly noun: string;
    }
  >
> = {
  claude: {
    steps: ['Open Claude and press Authorize.', 'Copy the code it shows. Paste it here.'],
    label: 'Code from Claude',
    hint: 'Paste the code here',
    kind: 'code',
    noun: 'code',
  },
  chatgpt: {
    steps: [
      'Open ChatGPT and sign in.',
      'The page it ends on does not load. That is right. Copy its address and paste it here.',
    ],
    label: 'Address from ChatGPT',
    hint: 'Paste the address here',
    kind: 'address',
    noun: 'address',
  },
};

/**
 * A plan: one page to open, one thing to bring back; or the way to a key.
 *
 * THE BUTTON RULE: Open and Copy link are real buttons in the first line, Check is at the field (and the paste is checked by itself),
 * and the bottom button is only Next: dark until the sign-in was taken, then lit, and it only goes on.
 */
export function PlanPage({
  have,
  installed,
  state,
  problem,
  onBack,
  onSignIn,
  onOpened,
  renew,
  onCode,
  onKey,
  onNext,
  clock,
  copy,
  open,
}: {
  readonly have: Have;
  readonly installed: boolean | undefined;
  readonly state: PlanState;
  readonly problem: string | undefined;
  readonly onBack: () => void;
  /** The press of a sign-in that does not start by itself: Install, or Sign in. */
  readonly onSignIn: () => void;
  /** The link was opened or copied. */
  readonly onOpened: () => void;
  /** Makes a new sign-in over the running one and answers its link. */
  readonly renew: () => Promise<string | undefined>;
  /** Takes what came back, once: read from the field by the act that sends it and kept nowhere. */
  readonly onCode: (code: string) => Promise<unknown>;
  readonly onKey: () => void;
  /** Goes on: the sign-in was taken. Sends nothing. */
  readonly onNext: () => void;
  readonly clock?: () => number;
  readonly copy?: ClipboardWriter;
  readonly open?: WindowOpener;
}): ReactNode {
  const tool = have.plan?.tool ?? have.tools[0];
  const said = useId();
  const field = useRef<KeyFieldHandle | null>(null);
  const back = BRING_BACK[have.id];
  const url = state.kind === 'open' || state.kind === 'checking' ? state.url : undefined;
  const [filled, setFilled] = useState(false);
  const one = useOneCode({
    kind: back?.kind ?? 'code',
    link: url,
    read: () => field.current?.read() ?? '',
    clear: () => field.current?.clear(),
    filled,
    send: onCode,
  });
  const started = state.kind === 'open' || state.kind === 'checking' || state.kind === 'accepted';
  const wrong = problem !== undefined || (state.kind === 'open' && state.rejected);
  const checking = state.kind === 'checking' || one.sending;
  const missing =
    state.kind === 'open'
      ? state.opened
        ? `Paste the ${back?.noun ?? 'code'} first.`
        : `Open ${have.name} first.`
      : undefined;
  const lineProps = {
    tool: have.name,
    renew,
    onOpened,
    ...(clock === undefined ? {} : { now: clock }),
    ...(copy === undefined ? {} : { copy }),
    ...(open === undefined ? {} : { open }),
  } as const;
  return (
    <Page
      title={`Sign in to ${have.name}`}
      {...(started ? {} : { line: have.id === 'claude' ? 'For a Pro or Max plan.' : 'For a Plus or Pro plan.' })}
      page={`express.plan.${have.id}`}
      pose={wrong ? 'worried' : state.kind === 'accepted' ? 'cheer' : 'sit'}
      progress={progressAt(2)}
      // Lit while the answer is out too: a provider that does not answer never holds a person here. Back ends the sign-in.
      back={{ onClick: onBack }}
      next={{ label: 'Next', disabled: state.kind !== 'accepted', onClick: onNext }}
    >
      <div className="fy-ex-stack">
        {back !== undefined && (state.kind === 'open' || state.kind === 'checking') ? (
          <>
            <SignInLine
              {...lineProps}
              words={back.steps[0]}
              url={state.url}
              opened={state.kind === 'checking' ? true : state.opened}
              {...(state.expiresAt === undefined ? {} : { expiresAt: state.expiresAt })}
            />
            <p className="fy-ex-small">{back.steps[1]}</p>
            {checking ? (
              <SentValue
                words={takenWords(have.name)}
                late={`${have.name} has not answered yet. You can wait, or go Back and start over.`}
              />
            ) : (
              <div className="fy-ex-key-row" data-express-code-row="">
                <KeyField
                  label={back.label}
                  placeholder={back.hint}
                  invalid={wrong}
                  busy={false}
                  describedBy={said}
                  onKey={how => one.take(how)}
                  onFilled={setFilled}
                  handle={field}
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!filled}
                  onClick={() => one.take('button')}
                  data-express-check=""
                >
                  Check
                </Button>
              </div>
            )}
            <div id={said} className="fy-ex-under" aria-live="polite">
              {checking ? null : one.said !== undefined ? (
                <Problem words={one.said} />
              ) : state.kind === 'open' && state.rejected && problem === undefined ? (
                <Problem words={`${have.name} did not accept that. Open it again and copy all of the new code.`} />
              ) : null}
            </div>
          </>
        ) : null}
        {state.kind === 'accepted' && back !== undefined ? (
          <>
            <ol className="fy-ex-steps">
              <li data-done="">
                <span>{back.steps[0]}</span>
              </li>
              <li data-done="">
                <span>{back.steps[1]}</span>
              </li>
            </ol>
            <p className="fy-ex-said" data-tone="ok" data-express-signed-in="">
              <Check size={20} aria-hidden="true" />
              <span>Signed in.</span>
            </p>
          </>
        ) : null}
        {problem === undefined ? null : <Problem words={problem} />}
        {started ? null : (
          <>
            {state.kind === 'getting-ready' ? (
              state.installing ? (
                <p className="fy-ex-said" role="status">
                  <Spinner size={18} />
                  <span>{state.words}</span>
                </p>
              ) : (
                <SignInLine
                  {...lineProps}
                  words={back?.steps[0] ?? `Open ${have.name}.`}
                  url={undefined}
                  opened={false}
                />
              )
            ) : (
              <>
                <p className="fy-ex-small" data-express-needs="">
                  {installed === false ? `${toolName(tool)} is needed first.` : toolLine(have, tool, installed)}
                </p>
                <div className="fy-ex-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={installed === undefined}
                    onClick={onSignIn}
                    data-express-sign-in=""
                  >
                    {installed === false ? 'Install' : `Sign in to ${have.name}`}
                  </Button>
                </div>
              </>
            )}
            <p className="fy-ex-small">
              <button type="button" className="fy-inline-action" data-express-use-key="" onClick={onKey}>
                I have an API key instead
              </button>
            </p>
          </>
        )}
        {missing === undefined ? null : (
          <p className="fy-ex-small" data-express-missing="">
            {missing}
          </p>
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
  /** Goes on, when the key works. It sends nothing: the key was sent once, by the paste or by Check. */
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
      next={{ label: 'Next', disabled: state.kind !== 'works', busy: state.kind === 'checking', onClick: onContinue }}
    >
      <div className="fy-ex-stack">
        <div className="fy-ex-key-row" data-express-key-row="">
          <KeyField
            label={`${have.keyOf} key`}
            invalid={state.kind === 'refused'}
            busy={settled}
            describedBy={said}
            onKey={() => take()}
            onFilled={setFilled}
            handle={field}
          />
          <Button
            type="button"
            variant="secondary"
            disabled={!filled || settled}
            busy={state.kind === 'checking'}
            busyLabel="Checking…"
            onClick={() => take()}
            data-express-check=""
          >
            Check
          </Button>
        </div>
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
          onTool={picked => onTool(picked, () => field.current?.read() ?? '')}
        />
        {state.kind === 'works' || settled ? null : (
          <p className="fy-ex-small" data-express-missing="">
            {filled ? 'Press Check.' : 'Paste the key first.'}
          </p>
        )}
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
            ) : task.state === 'left-out' ? (
              <Minus size={16} />
            ) : null}
          </span>
          <span>
            {task.words}
            {task.reason === undefined ? null : <span className="fy-ex-tasks__why">{task.reason}</span>}
          </span>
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
