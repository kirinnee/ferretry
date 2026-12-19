/**
 * "Install Claude Code" — the first page of the Claude segment. It decides alone whether to show: Claude found on this
 * machine → `skip('not-needed')`, nothing drawn. Not found → the exact command first, then one button that runs it
 * through Runtimes' installer (fixed argv, no shell, no sudo, behind the passkey step-up; the manager's last lines come
 * back scrubbed). The command is read from the installer's own plan, never made up here, and nothing installs until the
 * person presses the button.
 */
import { StepDemo } from '@ferretry/app';
import { ActionButton, isStepUpRefusal } from '@ferretry/app/ui';
import { SetupToolSchema, type ToolInstallPlan, ToolInstallResultSchema } from '@ferretry/plugin-runtimes/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import type { ClaudeCodeClient } from '../../lib/client.ts';
import { InstalledDemo } from './demos.tsx';
import type { StepPageProps } from './props.ts';
import { sentenceOf } from './words.ts';

/** Only the tools list of the scan is read here; the rest is the import wizard's. */
const ScanToolsSchema = z.looseObject({ tools: z.array(SetupToolSchema) });

const UPDATE = 'GET /v1/claude-code/update' as const;
const SCAN = 'GET /v1/runtimes/setup/scan' as const;
const INSTALL = 'POST /v1/runtimes/machine/tools/install' as const;

/**
 * While Claude Code is not installed this page holds `busy`, so the shell's Next stays locked (Later and Skip stay): the
 * shell records the default on Next (O1 rule 5), and "not installed yet" must not be recorded as done. `done()` is called
 * only once the install has succeeded.
 */
const HOLD = 'Install Claude Code to continue';

type Read =
  | { readonly kind: 'reading' }
  /** Found: nothing to draw (the shell has been told to move on). */
  | { readonly kind: 'found' }
  /** The machine wants a passkey before it shows the plan; asked only when the person presses. */
  | { readonly kind: 'confirm' }
  | { readonly kind: 'plan'; readonly plan: ToolInstallPlan }
  | { readonly kind: 'installed'; readonly lines: readonly string[] }
  | { readonly kind: 'failed'; readonly sentence: string };

/** Only where the binary stands is read from the update view; the rest of it is Settings’. */
const LocationSchema = z.looseObject({ location: z.looseObject({ state: z.string() }) });

export function InstalledPage({ client, step }: StepPageProps<ClaudeCodeClient>) {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const decided = useRef(false);
  /** The page has told the shell to hold Next. */
  const holding = useRef(false);

  /** Tell the shell once: show (ready) or move on (skip). */
  const decide = useCallback(
    (show: boolean): void => {
      if (decided.current) return;
      decided.current = true;
      if (show) {
        step?.ready();
        step?.busy(HOLD);
        holding.current = true;
      } else step?.skip('not-needed');
    },
    [step],
  );

  /** Claude turned up: the success this page waits for if it is holding Next, otherwise nothing to show. */
  const markFound = useCallback((): void => {
    setRead({ kind: 'found' });
    if (holding.current) {
      holding.current = false;
      step?.busy(null);
      step?.done();
    } else decide(false);
  }, [decide, step]);

  /** Reads the installer's plan; says whether Claude is on the machine, still missing (`plan`), or could not be read. */
  const readPlan = useCallback(
    async (quiet: boolean, fresh = false): Promise<'found' | 'plan' | 'unread'> => {
      try {
        // `fresh` is an explicit "Check again": the daemon looks the tools up now, not from its last ten seconds.
        const scan = ScanToolsSchema.parse(
          await client.call(SCAN, { quiet, ...(fresh ? { query: { fresh: '1' } } : {}) }),
        );
        const tool = scan.tools.find(entry => entry.harness === 'claude-code');
        if (tool === undefined || tool.installed) {
          markFound();
          return 'found';
        }
        setRead({ kind: 'plan', plan: tool.install });
        decide(true);
        return 'plan';
      } catch (error) {
        if (quiet && isStepUpRefusal(error)) setRead({ kind: 'confirm' });
        else setRead({ kind: 'failed', sentence: sentenceOf(error) });
        decide(true);
        return 'unread';
      }
    },
    [client, decide, markFound],
  );

  /** Where the binary stands, from the update view; an unreadable view is "not known to be installed". */
  const isLocated = useCallback(async (): Promise<boolean> => {
    try {
      return LocationSchema.parse(await client.call(UPDATE, { quiet: true })).location.state === 'located';
    } catch {
      return false;
    }
  }, [client]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const located = await isLocated();
      if (!alive) return;
      if (located) {
        setRead({ kind: 'found' });
        decide(false);
        return;
      }
      await readPlan(true);
    })();
    return () => {
      alive = false;
    };
  }, [decide, isLocated, readPlan]);

  /** The person installed it themselves (or the manual command ran): look again with the same detection. */
  const checkAgain = async (): Promise<void> => {
    setNote(null);
    setWorking(true);
    try {
      if (await isLocated()) markFound();
      else if ((await readPlan(true, true)) === 'plan') setNote('Claude Code is still not on this machine.');
    } finally {
      setWorking(false);
    }
  };

  const install = async (shown: string): Promise<void> => {
    setNote(null);
    setWorking(true);
    step?.busy('Installing Claude Code…');
    let succeeded = false;
    try {
      // The request names the command the person is looking at: the daemon re-plans, and runs only that very command.
      const result = ToolInstallResultSchema.parse(
        await client.call(INSTALL, {
          body: { harnesses: ['claude-code'], shown: [{ harness: 'claude-code', command: shown }] },
        }),
      );
      const outcome = result.outcomes.find(entry => entry.harness === 'claude-code');
      if (outcome?.outcome === 'installed' || outcome?.outcome === 'already-installed') {
        setRead({ kind: 'installed', lines: outcome.outcome === 'installed' ? outcome.output : [] });
        succeeded = true;
      } else if (outcome?.outcome === 'failed')
        setNote(`${outcome.reason} To do it yourself, run: ${outcome.manualCommand}`);
      else setNote('Nothing was installed.');
    } catch (error) {
      setNote(sentenceOf(error));
      // The daemon may have refused because its plan moved since it was shown (nothing ran): read it again and show the
      // command it has now, for a new press.
      await readPlan(true);
    } finally {
      setWorking(false);
      if (succeeded) {
        holding.current = false;
        step?.busy(null);
        step?.done();
      } else if (holding.current) step?.busy(HOLD);
    }
  };

  if (read.kind === 'reading' || read.kind === 'found') return null;
  // The way out of a manual command: after a refused auto install, or when there is no package manager to run it.
  const canCheckAgain = read.kind === 'plan' && (read.plan.kind === 'no-package-manager' || note !== null);
  const shownCommand = read.kind === 'plan' && read.plan.kind === 'runnable' ? read.plan.command : '';
  /** The demo types the command this page shows (the installer's plan): none is known, none is drawn. */
  const demoCommand =
    shownCommand !== ''
      ? shownCommand
      : read.kind === 'plan' && read.plan.kind === 'no-package-manager'
        ? (read.plan.manualCommand ?? '')
        : '';
  return (
    <div className="cc-step" data-onboarding-step="claude-code.installed">
      <p className="cc-step__line">Claude Code runs the ferrets that use your Claude account.</p>
      {read.kind === 'confirm' ? (
        <div className="cc-actions">
          <ActionButton onAction={() => readPlan(false)} busyLabel="Reading…">
            Show the install command
          </ActionButton>
        </div>
      ) : null}
      {read.kind === 'failed' ? (
        <p role="alert" className="cc-step__line">
          {read.sentence}
        </p>
      ) : null}
      {read.kind === 'plan' && read.plan.kind === 'runnable' ? (
        <>
          <p className="cc-step__line">Runs exactly this when you press Install:</p>
          <pre className="cc-command" data-install-command="">
            {read.plan.command}
          </pre>
          <div className="cc-actions cc-actions--stretch">
            <ActionButton
              variant="primary"
              disabled={working}
              busyLabel="Installing…"
              data-install-run=""
              onAction={() => install(shownCommand)}
            >
              Install Claude Code
            </ActionButton>
          </div>
        </>
      ) : null}
      {read.kind === 'plan' && read.plan.kind === 'no-package-manager' ? (
        <>
          {read.plan.manualCommand === undefined ? (
            <p className="cc-step__line">{read.plan.reason}</p>
          ) : (
            <>
              <p className="cc-step__line">{read.plan.reason} To do it yourself, run:</p>
              <pre className="cc-command" data-install-command="">
                {read.plan.manualCommand}
              </pre>
            </>
          )}
        </>
      ) : null}
      {read.kind === 'installed' ? (
        <p role="status" className="cc-step__line" data-installed="">
          Claude Code is installed.{read.lines.length === 0 ? '' : ` ${read.lines.join(' ')}`}
        </p>
      ) : null}
      {note === null ? null : (
        <p role="alert" className="cc-step__line">
          {note}
        </p>
      )}
      {canCheckAgain ? (
        <div className="cc-actions">
          <ActionButton disabled={working} busyLabel="Checking…" onAction={checkAgain}>
            Check again
          </ActionButton>
        </div>
      ) : null}
      {demoCommand === '' ? null : (
        <StepDemo>
          <InstalledDemo command={demoCommand} />
        </StepDemo>
      )}
    </div>
  );
}
