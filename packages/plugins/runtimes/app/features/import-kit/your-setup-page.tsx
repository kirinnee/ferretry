/**
 * "Bring your setup over?": the ONE first-run page for what a person already has. It replaces the start page, the
 * import-choice page, five checklist pages, the conversations page, the import-run page and the ready page of each tool.
 *
 *   - Shown only when something is worth asking: a tool the person ticked has things on this computer to bring, or another
 *     paired machine already has runtimes to copy. Otherwise it passes itself over (`notNeeded`, run-only).
 *   - One choice per tool: Bring everything found (the default), Choose (the checklist opens under the row), Start fresh.
 *   - Nothing is written on a pick. Next runs the imports through the ordinary change path (`step.commit`, rule 8), once per
 *     tool (a tool already brought in is not sent again when a later tool's import is retried).
 *   - "Copy from <machine>" is the first row, only when a paired machine has runtimes; the copy is its own reviewed change.
 *     While no copy is offered (`copy-offered.ts`) one line stands there instead, and another machine alone is no reason to
 *     show the page.
 */
import { ChoiceList, type ChoiceListOption, daemonOfClient, type DaemonReach, useEveryDaemon } from '@ferretry/app';
import { useBusyAction } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type ImportItemId, PAST_CONVERSATIONS_LINE } from '../../../contract/index.ts';
import type { LiveRuntimesClient } from '../../lib/client.ts';
import { Button } from '../../ui.ts';
import { COPY_LATER, COPY_OFFERED } from '../fleet/setup/copy-offered.ts';
import { CopySettings } from '../fleet/setup/copy-settings.tsx';
import { type AccountChanges, useAccountChanges } from '../fleet/shell/apply-change-panel.tsx';
import { readMachine } from '../fleet/shell/apply-change.ts';
import { FoundList, LeftBehindList } from './found-list.tsx';
import { ImportPartialNote } from './import-partial.tsx';
import { plural } from './mapping-words.ts';
import { useApplyImport } from './use-apply-import.ts';
import { useScan } from './use-harness-scan.ts';
import type { ToolModel } from './model.ts';
import {
  bringWords,
  changeFor,
  foundCount,
  startingChoice,
  type SetupMode,
  type ToolChoice,
  toolsToAsk,
} from './your-setup-model.ts';

/** The scan this page and the Settings re-import share is the machine's; this run key starts it over for a new first run. */
const SETUP_RUN = 'onboarding-your-setup';

const MODE_WORDS = {
  everything: 'Bring everything found',
  choose: 'Choose what to bring',
  fresh: 'Start fresh',
} as const satisfies Record<SetupMode, string>;

/** Another paired machine that has runtimes to copy: the names, once every one has answered (`null` while any is out). */
function useCopySources(
  own: LiveRuntimesClient,
  reaches: readonly DaemonReach[] | undefined,
): readonly string[] | null {
  const live = useEveryDaemon();
  const everyone = reaches ?? live;
  const mine = daemonOfClient(own);
  const others = useMemo(() => everyone.filter(row => row.daemon !== mine && row.online), [everyone, mine]);
  const [names, setNames] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all(
      others.map(row =>
        readMachine(row.client as LiveRuntimesClient).then(
          machine => (machine.setUp ? [row.machine] : []),
          () => [] as string[],
        ),
      ),
    ).then(found => live && setNames(found.flat()));
    return () => {
      live = false;
    };
  }, [others]);
  return names;
}

function ToolChoiceList({
  model,
  choice,
  onChange,
  heading,
}: {
  readonly model: ToolModel;
  readonly choice: ToolChoice;
  readonly onChange: (next: ToolChoice) => void;
  readonly heading: boolean;
}) {
  const toggle = (id: ImportItemId, on: boolean): void => {
    const left = new Set(choice.left);
    if (on) left.delete(id);
    else left.add(id);
    onChange({ ...choice, left });
  };
  const options: readonly ChoiceListOption[] = [
    { id: 'everything', title: MODE_WORDS.everything, badge: 'Recommended', value: bringWords(model) },
    {
      id: 'choose',
      title: MODE_WORDS.choose,
      value: `${plural(foundCount(model), 'item')} found. Tick what you want.`,
      detail: (
        <FoundList
          harness={model.harness}
          groups={model.groups}
          left={choice.left}
          leftAlone={model.leftAlone}
          showConversations={false}
          onToggle={toggle}
          tickedEnv={choice.tickedEnv}
          onTickEnv={(name, on) => {
            const tickedEnv = new Set(choice.tickedEnv);
            if (on) tickedEnv.add(name);
            else tickedEnv.delete(name);
            onChange({ ...choice, tickedEnv });
          }}
          updates={model.updates}
          declined={choice.declined}
          onTakeUpdate={(reference, on) => {
            const declined = new Set(choice.declined);
            if (on) declined.delete(reference);
            else declined.add(reference);
            onChange({ ...choice, declined });
          }}
        />
      ),
    },
    { id: 'fresh', title: MODE_WORDS.fresh, value: 'Bring nothing. You can import later from Settings.' },
  ];
  return (
    <section className="flex min-w-0 flex-col gap-2" data-your-setup-tool={model.harness}>
      {heading ? (
        <h3 className="m-0 px-1 text-meta font-semibold uppercase tracking-wide text-muted">{model.label}</h3>
      ) : null}
      <ChoiceList
        label={`What to bring over from ${model.label}`}
        mode="one"
        value={choice.mode}
        onChange={id => onChange({ ...choice, mode: id === 'choose' || id === 'fresh' ? id : 'everything' })}
        groups={[{ id: model.harness, label: model.label, options }]}
      />
      {/* Next brings everything at once, so what does not come is said here too; Choose says it in its own list. */}
      {choice.mode !== 'everything' || model.leftAlone.said.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-your-setup-left-behind={model.harness}>
          <LeftBehindList said={model.leftAlone.said} />
        </ul>
      )}
    </section>
  );
}

export interface YourSetupProps {
  readonly client: LiveRuntimesClient;
  readonly machineName: string;
  /** This machine already has runtimes. */
  readonly hasSetup: boolean;
  readonly step: StepHost | undefined;
  /** The machines to copy from, where the shell is not the one to say (a test); absent: every paired machine the shell lists. */
  readonly reaches?: readonly DaemonReach[];
  /** Whether a copy is offered; a test says so itself. */
  readonly offerCopy?: boolean;
}

export function YourSetup({ client, machineName, hasSetup, step, reaches, offerCopy = COPY_OFFERED }: YourSetupProps) {
  const { read: currentRead, models, look } = useScan(client, { run: SETUP_RUN });
  const beforeLook = useRef(currentRead);
  const looking = useBusyAction(() => {
    beforeLook.current = currentRead;
    return look();
  });
  const read = looking.pending ? beforeLook.current : currentRead;
  const copySources = useCopySources(client, reaches);
  const changes: AccountChanges = useAccountChanges({ client });
  const imports = useApplyImport(client);
  const [choices, setChoices] = useState<Readonly<Record<string, ToolChoice>>>({});
  const [copy, setCopy] = useState(false);
  /** The page decided it has nothing to ask: it draws nothing while the shell passes over it. */
  const [passedOver, setPassedOver] = useState(false);
  const decided = useRef(false);
  /** The latest apply, read by the save Next runs (it changes every render and must not re-register the save). */
  const apply = useRef(imports.apply);
  apply.current = imports.apply;
  /** The tools whose import already landed in this run: a retry after a later tool's refusal never sends them again. */
  const landed = useRef<Set<string>>(new Set());

  const asked = useMemo(() => (models === null ? [] : toolsToAsk(models, step?.picked)), [models, step?.picked]);
  const choiceOf = useCallback((harness: string): ToolChoice => choices[harness] ?? startingChoice, [choices]);
  const reading = read.kind === 'idle' || read.kind === 'reading';

  // Shown only when there is something to ask. The decision waits for the scan and for every other machine's answer, and is made
  // once, before the page draws (rule 7: a page that was shown can never pass itself over).
  useEffect(() => {
    if (decided.current || step === undefined || reading || copySources === null) return;
    decided.current = true;
    if (read.kind === 'ready' && asked.length === 0 && (!offerCopy || copySources.length === 0)) {
      setPassedOver(true);
      step.notNeeded();
    } else step.ready();
  }, [reading, read.kind, asked.length, copySources, offerCopy, step]);

  // Next runs the imports (rule 8). Registered again whenever a pick changes; Back and Later never run it.
  useEffect(() => {
    if (step === undefined || models === null) return;
    const work = asked.flatMap(model => {
      const change = changeFor(model, choiceOf(model.harness));
      return change === null ? [] : [{ model, change }];
    });
    step.commit(
      work.length === 0
        ? null
        : async () => {
            step.busy('Bringing it over…');
            for (const { model, change } of work) {
              if (landed.current.has(model.harness)) continue;
              const done = await apply.current(change, model.label);
              if (done === null)
                throw new Error(
                  'Nothing more was brought over. Read the reason on this page, then press Next to try again.',
                );
              landed.current.add(model.harness);
            }
          },
    );
  }, [step, models, asked, choiceOf]);

  if (reading || copySources === null || passedOver) return null;

  if (read.kind === 'confirm' || read.kind === 'failed')
    return (
      <div className="flex min-w-0 flex-col gap-3" data-your-setup="" data-your-setup-read={read.kind}>
        <p role={read.kind === 'failed' ? 'alert' : undefined} className="m-0 text-cell leading-base text-muted">
          {read.kind === 'failed'
            ? read.sentence
            : 'Ferretry needs your OK before it reads what your AI tools keep on this computer.'}
        </p>
        <div>
          <Button
            type="button"
            variant={read.kind === 'confirm' ? 'primary' : undefined}
            busy={looking.spinner}
            busyLabel="Reading…"
            disabled={looking.pending}
            aria-busy={looking.pending || undefined}
            onClick={() => void looking.run()}
          >
            {read.kind === 'confirm' ? 'Show what is there' : 'Try again'}
          </Button>
        </div>
      </div>
    );

  const copyLabel = copySources.length === 1 ? `Copy from ${copySources[0] ?? ''}` : 'Copy from another machine';
  return (
    <div className="flex min-w-0 flex-col gap-6" data-your-setup="">
      {copySources.length === 0 || offerCopy ? null : (
        <p className="m-0 text-cell leading-base text-muted" data-your-setup-copy-later="">
          {COPY_LATER}
        </p>
      )}
      {copySources.length === 0 || !offerCopy ? null : (
        <section className="flex min-w-0 flex-col gap-2" data-your-setup-copy="">
          <ChoiceList
            label="Copy from another machine"
            mode="many"
            value={copy ? ['copy'] : []}
            onChange={ids => setCopy(ids.includes('copy'))}
            groups={[
              {
                id: 'copy',
                label: 'Copy',
                options: [
                  {
                    id: 'copy',
                    title: copyLabel,
                    value: 'Its runtimes and settings. Sign-ins never travel.',
                    detail: (
                      <CopySettings
                        client={client}
                        machineName={machineName}
                        hasSetup={hasSetup}
                        changes={changes}
                        onCopied={() => step?.done()}
                        onDone={() => setCopy(false)}
                        doneLabel="Continue setup"
                        compact
                        {...(reaches === undefined ? {} : { reaches })}
                      />
                    ),
                  },
                ],
              },
            ]}
          />
        </section>
      )}
      {asked.map(model => (
        <ToolChoiceList
          key={model.harness}
          model={model}
          choice={choiceOf(model.harness)}
          heading={asked.length > 1}
          onChange={next => setChoices(current => ({ ...current, [model.harness]: next }))}
        />
      ))}
      {imports.changes.refusal === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-warn" data-import-refusal="">
          {imports.changes.refusal}
        </p>
      )}
      {imports.partial === null ? null : <ImportPartialNote partial={imports.partial} />}
      <p className="m-0 text-cell leading-base text-muted" data-your-setup-conversations="">
        {PAST_CONVERSATIONS_LINE}
      </p>
    </div>
  );
}
