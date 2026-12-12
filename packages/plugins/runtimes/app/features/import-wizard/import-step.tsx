/**
 * The import wizard, Settings › Import: Claude Code, then Codex, one page each (`tool-page.tsx`), for bringing a tool's
 * setup over again after the first run. It is drawn from the import kit (`../import-kit`), the same pieces Claude Code's
 * and Codex's own first-run pages use. A copy from another machine is `setup-transfer`'s Start page.
 */
import { Loading, useBusyAction } from '@ferretry/app/ui';
import { useRef } from 'react';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import type { AppComponent, SettingsProps } from '@ferretry/kernel/manifest';
import type { LiveRuntimesClient } from '../../lib/client.ts';
import { machineSettingsView } from '../../views/machine-settings-host.tsx';
import { Badge, Button } from '../../ui.ts';

import { harnessName, unsupportedHarnessSentence } from '../../../contract/harness-words.ts';
import { HARNESSES } from '../import-kit/model.ts';
import type { ApplyImportOptions } from '../import-kit/use-apply-import.ts';
import { ToolPage } from './tool-page.tsx';
import { useImportWizard } from './use-import-wizard.ts';

function Progress({
  at,
  onPick,
  state,
}: {
  readonly at: number;
  readonly onPick: (index: number) => void;
  readonly state: (harness: HarnessKey) => string;
}) {
  return (
    <ol
      className="m-0 grid list-none gap-2 p-0 grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]"
      aria-label="Tools to bring in"
      data-import-progress=""
    >
      {HARNESSES.map((harness, index) => (
        <li key={harness} className="min-w-0">
          <button
            type="button"
            aria-current={index === at ? 'step' : undefined}
            data-import-tab={harness}
            onClick={() => onPick(index)}
            className="kt-panel flex min-h-[44px] w-full cursor-pointer items-center gap-2 px-3 text-row font-semibold text-fg aria-[current=step]:border-accent aria-[current=step]:bg-accent-soft"
          >
            <span className="text-muted">{index + 1}</span>
            {harnessName(harness)}
            <Badge tone={state(harness) === 'Done' ? 'ok' : 'pend'}>{state(harness)}</Badge>
          </button>
        </li>
      ))}
    </ol>
  );
}

export function ImportStep({
  client,
  machineName,
  applyOptions,
}: {
  readonly client: LiveRuntimesClient;
  readonly machineName: string;
  /** How the import is applied (its deadline): a suite shortens the wait; the app takes the defaults. */
  readonly applyOptions?: ApplyImportOptions;
}) {
  const wizard = useImportWizard(client, applyOptions);
  const at = wizard.tool;
  const setAt = wizard.setTool;
  const { finished, setFinished } = wizard;
  const beforeLook = useRef(wizard.read);
  const looking = useBusyAction(() => {
    beforeLook.current = wizard.read;
    return wizard.look();
  });
  // Keep the pressed control on screen until its read answers, including a refused read.
  const read = looking.pending ? beforeLook.current : wizard.read;

  if (read.kind === 'confirm')
    return (
      <div className="kt-panel flex min-w-0 flex-col gap-2 p-panel" data-import-confirm="" data-import-wizard="">
        <p className="m-0 text-row font-semibold text-fg">Looking at your setup needs your OK</p>
        <p className="m-0 text-cell text-muted">
          {`${machineName} asks you to confirm with your passkey before it shows what Claude Code and Codex hold here. Nothing is read until you press the button.`}
        </p>
        <div>
          <Button
            type="button"
            variant="primary"
            data-import-look=""
            busy={looking.spinner}
            busyLabel="Reading…"
            disabled={looking.pending}
            aria-busy={looking.pending || undefined}
            onClick={() => void looking.run()}
          >
            Look at my setup
          </Button>
        </div>
      </div>
    );

  if (read.kind === 'reading' || wizard.models === null)
    return read.kind === 'failed' ? (
      <div className="flex flex-wrap items-center gap-2" data-import-unreadable="">
        <p role="alert" className="m-0 text-cell leading-base text-warn">
          {read.sentence}
        </p>
        <Button
          type="button"
          size="sm"
          busy={looking.spinner}
          busyLabel="Reading…"
          disabled={looking.pending}
          aria-busy={looking.pending || undefined}
          onClick={() => void looking.run()}
        >
          Try again
        </Button>
      </div>
    ) : (
      <Loading kind="page" compact label="Looking at what is on this machine…" />
    );

  const stateOf = (harness: HarnessKey): string => {
    const end = wizard.ends[harness];
    return end === undefined ? 'To do' : end.kind === 'imported' ? 'Done' : 'Left out';
  };
  const last = at === HARNESSES.length - 1;
  const harness = HARNESSES[at] ?? '';
  const model = wizard.models[harness];

  return (
    <div className="flex min-w-0 flex-col gap-4" data-onboarding-step-body="import" data-import-wizard="">
      <p className="m-0 text-cell leading-base text-muted">
        Bring your {HARNESSES.map(item => harnessName(item)).join(' and ')} setup over. Ferretry reads them; it never
        changes them.
      </p>
      <Progress
        at={at}
        onPick={index => {
          setFinished(false);
          setAt(index);
        }}
        state={stateOf}
      />
      {finished ? (
        <div className="kt-panel flex min-w-0 flex-col gap-1 p-panel" role="status" data-import-finished="">
          <p className="m-0 text-row font-semibold text-fg">
            {HARNESSES.length === 2 ? 'That’s both tools.' : 'That’s every tool.'}
          </p>
          <p className="m-0 text-cell text-muted">
            {HARNESSES.map(item => `${harnessName(item)}: ${stateOf(item).toLowerCase()}`).join(' · ')}
          </p>
        </div>
      ) : model === undefined ? (
        <p className="m-0 text-cell text-muted" role="status" data-import-unusable={harness}>
          {unsupportedHarnessSentence(harness)}
        </p>
      ) : (
        <ToolPage
          key={harness}
          model={model}
          wizard={wizard}
          machineName={machineName}
          nextLabel={last ? 'Finish' : `Next: ${harnessName(HARNESSES[at + 1] ?? harness)}`}
          onNext={() => (last ? setFinished(true) : setAt(at + 1))}
        />
      )}
    </div>
  );
}

export const createImportStep = (client: LiveRuntimesClient): AppComponent<SettingsProps> =>
  machineSettingsView(client, ({ client: machineClient, machineName }) => (
    <ImportStep client={machineClient} machineName={machineName} />
  ));
