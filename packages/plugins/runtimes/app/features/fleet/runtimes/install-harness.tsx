/**
 * Install a tool that is missing on this machine: from the Runtimes tab (the Install link of a runtime whose tool is not here)
 * and on a sign-in that found no tool (`logins.missing-tool`).
 *
 * Nothing installs on the first press: it reads the machine's own plan for the tool and SHOWS its command (for a heavy tool like
 * dsh, the size first), and only the second press, Install, runs it. The request carries the command that was shown, so the
 * daemon refuses if the machine changed between the look and the press. The answer is one sentence, never the manager's raw output.
 */
import { useState } from 'react';
import { useBusyAction } from '@ferretry/app/ui';
import { SetupScanSchema, ToolInstallResultSchema } from '../../../../contract/index.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { Button } from '../../../ui.ts';
import { changeRefusalSentence } from '../shell/apply-change.ts';
import { installSentence } from '../../import-wizard/use-import-wizard.ts';

const SCAN_ROUTE = 'GET /v1/runtimes/setup/scan' as const;
const INSTALL_ROUTE = 'POST /v1/runtimes/machine/tools/install' as const;

type Step =
  | { readonly kind: 'closed' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'plan'; readonly command: string }
  | { readonly kind: 'by-hand'; readonly sentence: string }
  | { readonly kind: 'installing'; readonly command: string }
  | { readonly kind: 'done'; readonly sentence: string };

export interface InstallHarnessProps {
  readonly client: RuntimesClient;
  /** The tool's key, as the scan names it (`dsh`, `codex`). */
  readonly harness: string;
  readonly label: string;
  /** Told after each try, and whether the tool is on the machine now: the caller reads the machine again, or goes on. */
  readonly onInstalled: (here: boolean) => void;
  readonly className?: string;
  /** The first button's words; `Install` beside a line that already names the tool. */
  readonly open?: string;
}

export function InstallHarness({
  client,
  harness,
  label,
  onInstalled,
  className,
  open = 'Install',
}: InstallHarnessProps) {
  const [step, setStep] = useState<Step>({ kind: 'closed' });

  const look = async (): Promise<void> => {
    setStep({ kind: 'reading' });
    try {
      const scan = SetupScanSchema.parse(await client.call(SCAN_ROUTE, {}));
      const tool = scan.tools.find(item => item.harness === harness);
      if (tool === undefined || tool.installed) {
        setStep({ kind: 'done', sentence: `${label} is already installed.` });
        onInstalled(tool?.installed === true);
      } else if (tool.install.kind === 'runnable') setStep({ kind: 'plan', command: tool.install.command });
      else
        setStep({
          kind: 'by-hand',
          sentence: `${tool.install.reason}${tool.install.manualCommand === undefined ? '' : ` Run it yourself: ${tool.install.manualCommand}`}`,
        });
    } catch (error) {
      setStep({ kind: 'done', sentence: changeRefusalSentence(error) });
    }
  };

  const run = async (command: string): Promise<void> => {
    setStep({ kind: 'installing', command });
    try {
      const result = ToolInstallResultSchema.parse(
        await client.call(INSTALL_ROUTE, { body: { harnesses: [harness], shown: [{ harness, command }] } }),
      );
      const outcome = result.outcomes.find(item => item.harness === harness);
      setStep({ kind: 'done', sentence: outcome === undefined ? 'Nothing was installed.' : installSentence(outcome) });
      onInstalled(outcome !== undefined && outcome.outcome !== 'failed');
    } catch (error) {
      setStep({ kind: 'done', sentence: changeRefusalSentence(error) });
    }
  };

  const looking = useBusyAction(look);
  const installing = useBusyAction(run);

  if (step.kind === 'closed' || step.kind === 'reading')
    return (
      <Button
        type="button"
        busy={looking.spinner}
        busyLabel="Checking…"
        disabled={looking.pending}
        aria-busy={looking.pending || undefined}
        onClick={() => void looking.run()}
        className={
          className ?? 'cursor-pointer border-0 bg-transparent p-0 text-cell font-semibold text-accent underline'
        }
        data-install-harness={harness}
      >
        {open}
      </Button>
    );
  return (
    <div role="status" className="kt-panel flex min-w-0 flex-col gap-2 p-panel" data-install-panel={harness}>
      <p className="m-0 text-row font-semibold text-fg">{`Install ${label}`}</p>
      {step.kind === 'plan' || step.kind === 'installing' ? (
        <>
          <p className="m-0 text-cell text-muted">It will be installed with:</p>
          <pre className="m-0 whitespace-pre-wrap break-words font-mono text-cell text-fg" data-install-command="">
            {step.command}
          </pre>
          <Button
            type="button"
            variant="primary"
            busy={installing.spinner}
            busyLabel="Installing…"
            disabled={installing.pending}
            aria-busy={installing.pending || undefined}
            onClick={() => void installing.run(step.command)}
            data-install-run={harness}
          >
            {`Install ${label}`}
          </Button>
        </>
      ) : null}
      {step.kind === 'installing' ? (
        <p className="m-0 text-cell text-muted">Installing… this can take a few minutes.</p>
      ) : null}
      {step.kind === 'by-hand' || step.kind === 'done' ? (
        <p className="m-0 whitespace-pre-wrap text-cell text-muted" data-install-note="">
          {step.sentence}
        </p>
      ) : null}
    </div>
  );
}
