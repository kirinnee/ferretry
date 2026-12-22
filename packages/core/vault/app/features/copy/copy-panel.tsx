/**
 * "COPY TO ANOTHER MACHINE" (Settings › ‹machine› › Secrets): the panel over the three copy routes
 * (docs/secrets.md › Copying secrets to another machine). One thing at a time: pick the machine, tick what to copy, then TWO
 * separate presses (send from here, save there). The run itself is `CopyRun`; this file is the glue between it and the screens.
 *
 * The offer and the sealed copy live in the run's memory only, and leaving the panel drops them (the effect cleanup below).
 */
import {
  daemonOfClient,
  type DaemonReach,
  useAppHook,
  useEveryDaemon,
  useNoReaches,
  usePairedDaemons,
} from '@ferretry/app';
import { Button, Dialog, isStepUpRefusal } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  isVaultCopyAccounts,
  parseCopyAccountRows,
  type SecretList,
  VAULT_COPY_ACCOUNTS_HOOK,
} from '../../../contract/index.ts';
import type { VaultClient } from '../../shell.tsx';
import { listSecrets } from '../secrets/secrets-api.ts';
import {
  accountChoices,
  askOf,
  NO_TICKS,
  secretChoices,
  selectAllAccounts,
  selectAllSecrets,
  tickAccount,
  tickSecret,
  type Ticks,
} from './copy-choices.ts';
import { configureBlock, copyMachines } from './copy-machines.ts';
import { CopyRun, type RunState } from './copy-run.ts';
import {
  type AccountsLoad,
  ChooseStep,
  DoneStep,
  MachineStep,
  PartwayStep,
  SendStep,
  StoppedStep,
  UnknownStep,
} from './copy-steps.tsx';
import { COPY_BUTTON, COPY_INTRO, COPY_TITLE, RAN_OUT, TITLES } from './copy-words.ts';

type Stage = 'machine' | 'choose' | 'send';

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const IDLE: RunState = { phase: 'ready' };

/** The accounts a machine lists through the hook the Vault offers; `undefined` while no one provides it there. */
function useAccountRows(daemon: string | undefined, enabled: boolean) {
  const provided = useAppHook(daemon, VAULT_COPY_ACCOUNTS_HOOK);
  const provider = isVaultCopyAccounts(provided) ? provided : undefined;
  const [reads, setReads] = useState(0);
  const [load, setLoad] = useState<AccountsLoad>({ kind: 'loading' });
  useEffect(() => {
    if (!enabled) return undefined;
    if (provider === undefined) {
      setLoad({ kind: 'none' });
      return undefined;
    }
    let current = true;
    setLoad({ kind: 'loading' });
    // A provider that throws at once (not as a rejection) hides only this part, never the panel.
    Promise.resolve()
      .then(() => provider.list(reads > 0 ? { pressed: true } : undefined))
      .then(rows => {
        if (!current) return;
        const parsed = parseCopyAccountRows(rows);
        setLoad(parsed.success ? { kind: 'ready', rows: accountChoices(parsed.data) } : { kind: 'failed' });
      })
      .catch(cause => {
        if (current) setLoad(isStepUpRefusal(cause) ? { kind: 'stepUp' } : { kind: 'failed' });
      });
    return () => {
      current = false;
    };
  }, [provider, enabled, reads]);
  return { provider, load, again: () => setReads(count => count + 1) };
}

/** The other machine's secret names, for "already there": `undefined` while unread and when the read failed (`ok` tells which). */
function useHeld(target: DaemonReach | undefined) {
  const client = target?.client as VaultClient | undefined;
  const [held, setHeld] = useState<{ readonly ok: boolean; readonly names: readonly string[] } | undefined>();
  useEffect(() => {
    setHeld(undefined);
    if (client === undefined) return undefined;
    let current = true;
    listSecrets(client)
      .then(list => {
        if (current)
          setHeld({ ok: true, names: list.secrets.filter(one => one.scope === undefined).map(one => one.name) });
      })
      .catch(() => {
        if (current) setHeld({ ok: false, names: [] });
      });
    return () => {
      current = false;
    };
  }, [client]);
  return held;
}

/**
 * A copy whose save was on its way when the panel was closed. Closing must not lose its result, and opening the panel again must
 * not offer the same accounts as if nothing had happened: the section keeps the run in memory and the next opening shows it.
 * (It holds names, phases and, until the save has an answer, the sealed copy, in memory only. After a cancelled passkey the sealed
 * copy stays until the panel is opened again or the page is left; it is useless once its five minutes are over.)
 */
interface KeptRun {
  readonly run: CopyRun;
  readonly picked: string | undefined;
}

export function CopyPanel({
  client,
  list,
  onClose,
  resume,
  onKeep,
}: {
  readonly client: VaultClient;
  readonly list: SecretList;
  readonly onClose: () => void;
  readonly resume?: KeptRun | undefined;
  readonly onKeep?: ((kept: KeptRun) => void) | undefined;
}) {
  const here = daemonOfClient(client) ?? '';
  const rows = useEveryDaemon();
  const paired = usePairedDaemons();
  const ids = useMemo(() => paired.map(one => one.daemon), [paired]);
  const none = useNoReaches(ids);
  const machines = useMemo(() => copyMachines({ paired, here, rows, none }), [paired, here, rows, none]);

  const [stage, setStage] = useState<Stage>(resume === undefined ? 'machine' : 'send');
  const [picked, setPicked] = useState<string | undefined>(resume?.picked);
  const [ticks, setTicks] = useState<Ticks>(NO_TICKS);
  const [run, setRun] = useState<CopyRun | undefined>(resume?.run);
  const pickedNow = useRef(picked);
  pickedNow.current = picked;
  const keep = useRef(onKeep);
  keep.current = onKeep;

  const machine = machines.find(one => one.daemon === picked);
  const target = rows.find(row => row.daemon === picked);
  const hereRow = rows.find(row => row.daemon === here);
  const held = useHeld(stage === 'machine' ? undefined : target);
  const mine = useAccountRows(here, here !== '');
  const theirs = useAppHook(picked, VAULT_COPY_ACCOUNTS_HOOK);

  const secrets = useMemo(
    () => secretChoices(list, held === undefined ? [] : held.ok ? held.names : undefined),
    [list, held],
  );
  const accounts = mine.load;
  const accountRows = accounts.kind === 'ready' ? accounts.rows : [];

  const state = useSyncExternalStore(
    run?.subscribe ?? NO_SUBSCRIPTION,
    () => run?.state ?? IDLE,
    () => IDLE,
  );

  // Leaving the panel (or starting another run) drops the offer and the sealed copy: nothing more is sent after it. The one
  // exception is a save already on its way: it is kept, so its answer is not lost (see KeptRun).
  useEffect(
    () => () => {
      if (run === undefined) return;
      if (run.state.phase === 'saving' && keep.current !== undefined) keep.current({ run, picked: pickedNow.current });
      else run.drop();
    },
    [run],
  );

  // An offer that ran out is said so when it does, not only on the next press.
  const openUntil = state.phase === 'ready' || state.phase === 'sealed' ? state.openUntil : undefined;
  useEffect(() => {
    if (run === undefined || openUntil === undefined) return undefined;
    const timer = setTimeout(() => run.checkExpiry(), Math.max(0, openUntil - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [run, openUntil]);

  const choice = askOf(secrets, accountRows, ticks);
  const blocked = (() => {
    if (!('ask' in choice) || choice.ask.accounts === undefined) return undefined;
    const name = machine?.name ?? 'the other machine';
    return (
      (hereRow === undefined ? undefined : configureBlock(hereRow.authority('fleet', 'configure'), 'this machine')) ??
      (target === undefined ? undefined : configureBlock(target.authority('fleet', 'configure'), name))
    );
  })();
  const problem = 'problem' in choice ? choice.problem : blocked;

  const startRun = useCallback(() => {
    if (!('ask' in choice) || target === undefined || machine === undefined || blocked !== undefined) return;
    const targetProvider = isVaultCopyAccounts(theirs) ? theirs : undefined;
    setRun(
      new CopyRun(
        {
          here: client,
          target: target.client as VaultClient,
          press: target.press,
          ends: { picked: target.daemon, pickedName: machine.name, here },
          now: Date.now,
          ...(targetProvider === undefined
            ? {}
            : {
                targetAccounts: async () => {
                  const parsed = parseCopyAccountRows(await targetProvider.list());
                  if (!parsed.success) throw new Error('unreadable rows');
                  return parsed.data.map(row => row.title);
                },
              }),
        },
        choice.ask,
        accountRows
          .filter(row => choice.ask.accounts?.ids.includes(row.id) === true)
          .map(({ id, title, seed }) => ({ id, title, seed })),
      ),
    );
    setStage('send');
  }, [choice, target, machine, blocked, client, here, theirs, accountRows]);

  const again = (): void => {
    setRun(undefined);
    setTicks(current => ({ ...current, seeds: false }));
    setStage(picked === undefined ? 'machine' : 'choose');
  };

  const askedAccounts = run?.ask.accounts?.ids ?? [];
  const asked = run?.ask.names ?? [];
  const titleOf = (id: string): string => run?.accounts.find(row => row.id === id)?.title ?? id;
  const hasSeed = (id: string): boolean => run?.accounts.some(row => row.id === id && row.seed) === true;

  const ended =
    run !== undefined &&
    state.phase !== 'ready' &&
    state.phase !== 'sealed' &&
    state.phase !== 'sending' &&
    state.phase !== 'saving';
  const footer = ended ? undefined : stage === 'choose' && run === undefined ? (
    <>
      <Button className="min-h-[44px]" onClick={() => setStage('machine')} type="button" variant="quiet">
        Back
      </Button>
      <Button
        className="min-h-[44px]"
        disabled={problem !== undefined}
        onClick={startRun}
        type="button"
        variant="primary"
      >
        Next
      </Button>
    </>
  ) : stage === 'send' && run !== undefined ? (
    <>
      <Button
        className="min-h-[44px]"
        disabled={state.phase === 'saving'}
        onClick={again}
        type="button"
        variant="quiet"
      >
        Start again
      </Button>
      <Button className="min-h-[44px]" onClick={onClose} type="button" variant="quiet">
        Close
      </Button>
    </>
  ) : (
    <Button className="min-h-[44px]" onClick={onClose} type="button" variant="quiet">
      Close
    </Button>
  );

  const name = machine?.name ?? 'the other machine';
  let body: ReactNode;
  if (run !== undefined && state.phase === 'done')
    body = (
      <DoneStep
        accountsAsked={askedAccounts}
        hasSeed={hasSeed}
        machineName={name}
        onClose={onClose}
        result={state.result}
        seeds={run.ask.accounts?.seeds ?? false}
        titleOf={titleOf}
      />
    );
  else if (run !== undefined && state.phase === 'partway')
    body = (
      <PartwayStep
        canAgain={
          run.ask.names.length > 0 &&
          (state.facts === undefined ||
            state.facts.secrets.notHeld.length + state.facts.secrets.notConfirmed.length > 0)
        }
        accountsAsked={askedAccounts}
        facts={state.facts}
        machineName={name}
        onClose={onClose}
        onSecretsAgain={() => {
          // A new copy of the secrets alone, the same ones ticked, and NEVER the accounts: they are filed already.
          setTicks({ ...NO_TICKS, secrets: new Set(run.ask.names) });
          setRun(undefined);
          setStage('choose');
        }}
        says={state.says}
        titleOf={titleOf}
      />
    );
  else if (run !== undefined && state.phase === 'unknown')
    body = (
      <UnknownStep
        accountsAsked={askedAccounts.map(titleOf)}
        asked={asked}
        machineName={name}
        onCheckAgain={() => void run.recheck()}
        onClose={onClose}
        readBack={state.here}
      />
    );
  else if (state.phase === 'expired')
    body = (
      <StoppedStep
        onAgain={again}
        onClose={onClose}
        says={RAN_OUT(new Date(state.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}
        title={TITLES.expired}
      />
    );
  else if (run !== undefined && state.phase === 'stopped')
    body = <StoppedStep onAgain={again} onClose={onClose} says={state.says} title={TITLES.stopped} />;
  else if (stage === 'send' && run !== undefined)
    body = (
      <SendStep
        accounts={askedAccounts.length}
        hereId={here}
        machineId={target?.daemon ?? ''}
        machineName={name}
        onSave={() => void run.save()}
        onSend={() => void run.send()}
        secrets={asked.length}
        seeds={run.ask.accounts?.seeds ?? false}
        state={state}
      />
    );
  else if (stage === 'choose')
    body = (
      <ChooseStep
        accounts={accounts}
        machineName={name}
        onConfirmAccounts={mine.again}
        onTicks={setTicks}
        problem={problem}
        secrets={secrets}
        selectAccounts={shown => setTicks(current => selectAllAccounts(current, shown))}
        selectSecrets={shown => setTicks(current => selectAllSecrets(current, shown))}
        tickAccount={(id, on) => setTicks(current => tickAccount(current, id, on))}
        tickSecret={(secret, on) => setTicks(current => tickSecret(current, secret, on))}
        ticks={ticks}
      />
    );
  else
    body = (
      <MachineStep
        machines={machines}
        onPick={daemon => {
          setTicks(current => ({ ...current, seeds: false }));
          setPicked(daemon);
          setStage('choose');
        }}
        onUnlock={daemon => void rows.find(row => row.daemon === daemon)?.unlock()}
      />
    );

  return (
    <Dialog closeLabel="Close" footer={footer} onClose={onClose} open title={COPY_TITLE} width="34rem">
      {body}
    </Dialog>
  );
}

/** The one button on the Secrets page. The panel mounts only while open, so each opening starts clean. */
export function CopyToAnotherMachine({ client, list }: { readonly client: VaultClient; readonly list: SecretList }) {
  const [open, setOpen] = useState(false);
  const [resume, setResume] = useState<KeptRun | undefined>();
  const kept = useRef<KeptRun | undefined>(undefined);
  return (
    <section
      aria-label="Copy to another machine"
      className="kt-panel kt-panel--flat flex flex-col gap-2 py-panel"
      data-copy-section-card=""
    >
      <p className="m-0 text-cell leading-base text-muted">{COPY_INTRO}</p>
      <Button
        className="min-h-[44px] self-start"
        data-copy-open=""
        onClick={() => {
          setResume(kept.current);
          kept.current = undefined;
          setOpen(true);
        }}
        type="button"
      >
        {COPY_BUTTON}
      </Button>
      {open ? (
        <CopyPanel
          client={client}
          list={list}
          onClose={() => setOpen(false)}
          onKeep={next => {
            kept.current = next;
          }}
          resume={resume}
        />
      ) : null}
    </section>
  );
}
