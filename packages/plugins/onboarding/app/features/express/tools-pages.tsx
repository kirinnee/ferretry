/**
 * THE TWO PAGES EXPRESS ADDS FOR THE PROGRAMS IT INSTALLS: "Your computer's password" (only where sudo asks, right after the press on
 * Express) and "One line for you" (no password, or no way to get it here, and tmux is missing: no ferret can start without it).
 * The password part is the tools page's own (`PasswordAsk` and the shared field rules); nothing here calls the machine: every act is handed in.
 */
import { CodeBlock } from '@ferretry/app';
import { browserClipboardWriter, Button, CopyButton } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import { byHandAll, type ToolsView } from '../../../contract/index.ts';
import {
  managerWord,
  NIX_PRESS,
  NIX_STEP_LINE,
  NIX_STEP_TITLE,
  nixFacts,
  noBoxLine,
  nixUsable,
  ONE_LINE_TITLE,
  passwordFromLine,
  skipWords,
  thenWords,
} from '../host-tools/nix-words.ts';
import { PasswordAsk } from '../host-tools/password-ask.tsx';
import { NixValue } from '../host-tools/nix-value.tsx';
import { usePasswordField, usePasswordPause } from '../host-tools/password-field.ts';
import {
  byHandPlan,
  RESTARTED_WORDS,
  TIMED_OUT_WORDS,
  PAUSED_WORDS,
  pausedWords,
  whatRuns,
  wrongPasswordWords,
} from '../host-tools/tools-model.ts';
import { nixStepNeeded, passwordWords, type ToolsPlan } from './express-tools.ts';
import { Page } from './pages.tsx';

/** What the page says above the field, in the order of how much it matters. */
export interface AskWords {
  readonly restarted: boolean;
  /** The sentence of a press that was refused (not a wrong password: the passkey, a right). */
  readonly said: string | undefined;
}

export function AskPage({
  view,
  plan,
  words,
  asking,
  onRead,
  onOver,
  read,
  onInstall,
  onWithout,
  onBack,
}: {
  readonly view: ToolsView;
  readonly plan: ToolsPlan;
  readonly words: AskWords;
  /** The press went out and sudo's answer is not known yet: the button works and says so. */
  readonly asking: boolean;
  readonly read: () => Promise<ToolsView>;
  readonly onRead: (view: ToolsView) => void;
  /** The machine says the pause is over: the old "paused" of its last job no longer counts. */
  readonly onOver: () => void;
  /** The password goes out with the one press and the field is empty at once. */
  readonly onInstall: (password: string | undefined) => void;
  /** "Go on without it": nothing is installed by Express. */
  readonly onWithout: () => void;
  readonly onBack: () => void;
}): ReactNode {
  const job = view.job;
  const pausedUntil = view.password?.pausedUntil;
  const jobPaused = job?.state === 'finished' && job.refused === 'paused';
  const paused = pausedUntil !== undefined || jobPaused;
  const wrong = job?.state === 'finished' && job.refused === 'wrong-password';
  // The first press may be the Nix step: Nix is its own page, with its folder and what comes after it, and a field only where sudo asks.
  const nixLook = nixStepNeeded(plan, view) ? view.nix : undefined;
  const wantsField = plan.asks;
  const field = usePasswordField({ open: wantsField && !paused && !asking });
  usePasswordPause({
    pausedUntil,
    toldByJob: jobPaused && pausedUntil === undefined ? job?.id : undefined,
    read,
    onRead,
    onOver,
  });
  // The field stays drawn while sudo is asked, so it is not drawn new when the answer is a no: the cursor goes back into it then.
  const wasAsking = useRef(asking);
  const fieldRef = field.ref;
  const fieldOpen = wantsField && !paused && !field.timedOut;
  useEffect(() => {
    if (wasAsking.current && !asking && fieldOpen) fieldRef.current?.focus();
    wasAsking.current = asking;
  }, [asking, fieldOpen, fieldRef]);
  const runs = useMemo(() => whatRuns(view, plan.ids, plan.via), [view, plan.ids, plan.via]);
  const fromLine =
    plan.via === 'nix'
      ? passwordFromLine(
          view.tools.filter(row => plan.ids.includes(row.id)),
          plan.via,
        )
      : undefined;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const send = (): void => {
    if ((wantsField && !field.filled) || paused || asking) return;
    onInstall(wantsField ? field.take() : undefined);
  };
  return (
    <Page
      title={
        nixLook === undefined ? (wantsField ? 'Your computer’s password' : 'Install what is missing') : NIX_STEP_TITLE
      }
      line={nixLook === undefined ? passwordWords(view.password?.computer ?? 'this computer', plan) : NIX_STEP_LINE}
      page="express.ask"
      pose="sit"
      back={{ onClick: onBack, disabled: asking }}
      next={{
        label: nixLook === undefined ? 'Install' : NIX_PRESS,
        onClick: send,
        disabled: (wantsField && !field.filled) || paused || (wantsField && field.timedOut),
        busy: asking,
      }}
      quiet={{
        label: nixLook === undefined ? 'Go on without it' : 'Skip for now',
        onClick: onWithout,
        disabled: asking,
      }}
    >
      <div className="fy-ex-stack" data-express-ask="">
        {nixLook === undefined ? null : (
          <dl className="fy-ex-facts m-0" data-express-nix-facts="">
            {nixFacts(nixLook, wantsField).map(fact => (
              <div key={fact.label} className="fy-ex-fact">
                <dt className="text-muted">{fact.label}</dt>
                <dd className="m-0">
                  <NixValue value={fact.value} />
                </dd>
              </div>
            ))}
          </dl>
        )}
        {nixLook === undefined ? null : (
          <p className="m-0 text-cell text-muted" data-express-nix-then="">
            {thenWords(plan.head)}
          </p>
        )}
        {nixLook === undefined ? null : (
          <p className="m-0 text-cell text-muted" data-express-nix-skip="">
            {skipWords(plan.head.includes('tmux'))}
          </p>
        )}
        {words.restarted ? (
          <p className="fy-ex-said m-0" data-express-restarted="">
            {RESTARTED_WORDS}
          </p>
        ) : null}
        {words.said === undefined ? null : (
          <p role="alert" className="fy-ex-said m-0" data-tone="err" data-express-refused="">
            {words.said}
          </p>
        )}
        {wrong && !asking ? (
          <p role="alert" className="m-0 text-cell text-err" data-tools-wrong-password="">
            {wrongPasswordWords(job?.triesLeft)}
          </p>
        ) : null}
        {paused ? (
          <p role="alert" className="m-0 text-cell text-err" data-tools-paused="">
            {pausedUntil === undefined ? PAUSED_WORDS : pausedWords(Date.parse(pausedUntil), zone)}
          </p>
        ) : null}
        {wantsField && field.timedOut ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2" data-tools-timed-out="">
            <p className="fy-ex-said m-0">{TIMED_OUT_WORDS}</p>
            <Button variant="secondary" size="sm" onClick={field.again} data-tools-again-here="">
              Try again
            </Button>
          </div>
        ) : null}
        {!wantsField || paused || field.timedOut ? null : (
          <PasswordAsk
            secret={field.ref}
            user={view.password?.user}
            onInput={field.onInput}
            onEnter={send}
            runs={runs}
          />
        )}
        {fromLine !== undefined && nixLook === undefined && !paused && !field.timedOut ? (
          <p className="m-0 text-cell text-muted" data-express-from="">
            {fromLine}
          </p>
        ) : null}
      </div>
    </Page>
  );
}

/** E6: no password, or no way to get it here, and tmux is missing. The one line, Copy, and "Check again" IN that line. */
export function LinePage({
  view,
  checking,
  onCheck,
  onBack,
}: {
  readonly view: ToolsView;
  readonly checking: boolean;
  readonly onCheck: () => void;
  readonly onBack: () => void;
}): ReactNode {
  const line = byHandAll(view, ['tmux']);
  const writer = useMemo(() => browserClipboardWriter(), []);
  const computer = view.password?.computer;
  // With no command to run (no known package manager) the tools page's own words stand here, never "Run this:" over nothing.
  const sentence = line === '' ? byHandPlan(view).words.find(entry => entry.id === 'tmux')?.line : undefined;
  return (
    <Page
      title={ONE_LINE_TITLE}
      line={
        line === ''
          ? `No ferret can start without tmux.${sentence === undefined ? '' : ` ${sentence}`}`
          : `No ferret can start without tmux. Run this in a terminal${computer === undefined ? '' : ` on ${computer}`}:`
      }
      page="express.line"
      pose="think"
      back={{ onClick: onBack }}
      next={{ label: 'Next', hidden: true }}
    >
      <div className="fy-ex-stack" data-express-line="">
        {view.nix === undefined || nixUsable(view.nix) ? null : (
          <p className="fy-ex-said m-0" data-express-nix-line="">
            {noBoxLine(managerWord(view.manager), view.nix.reason, view.nix.half, view.nix.there)}
          </p>
        )}
        {line === '' ? null : (
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <CodeBlock code={line} lang="bash" />
            </div>
            <CopyButton text={line} label="Copy this line" write={writer} />
          </div>
        )}
        <div>
          <Button variant="primary" onClick={onCheck} disabled={checking} data-express-check="">
            {checking ? 'Checking…' : 'Check again'}
          </Button>
        </div>
      </div>
    </Page>
  );
}

/** The question page before the machine has been read: a quiet line and Back, so the page is never blank. */
export function LookingPage({
  onBack,
  failed,
  onTry,
}: {
  readonly onBack: () => void;
  /** The read is over and gave nothing: the page says so and offers one more read, never "Looking" for ever. */
  readonly failed: boolean;
  readonly onTry: () => void;
}): ReactNode {
  return (
    <Page
      title={failed ? 'Your computer did not answer' : 'Looking at your computer…'}
      line={failed ? 'Try again, or go back.' : 'This takes a moment.'}
      page="express.looking"
      pose="think"
      back={{ onClick: onBack }}
      next={{ label: 'Next', hidden: true }}
    >
      <div data-express-looking="">
        {failed ? (
          <Button variant="primary" onClick={onTry} data-express-try="">
            Try again
          </Button>
        ) : null}
      </div>
    </Page>
  );
}
