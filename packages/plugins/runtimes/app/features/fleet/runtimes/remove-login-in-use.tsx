/**
 * Removing a login that runtimes still use, on the Logins card (Logins' `logins.remove-in-use` slot).
 *
 * Each runtime on the login is moved to another READY login of the same tool or removed with it (nothing is chosen beforehand);
 * the machine's default runtime, when it goes, gets another default. Then the usual two steps: the daemon's dry run is shown in its own words, and one red button
 * removes the login. The daemon moves the runtimes and removes the login in ONE apply, and what it refuses is shown as it said it:
 * nothing here says "removed" before the daemon did.
 */
import { daemonOfClient } from '@ferretry/app';
import { Loading, WaitsForYourOk } from '@ferretry/app/ui';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { useCallback, useEffect, useId, useState } from 'react';
import type { AccountChangeView, MachineView, RuntimeView } from '../../../../contract/index.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { loginWords } from '../../../../contract/index.ts';
import { runtimeWords } from '../../../../contract/index.ts';
import { Button, SelectBox } from '../../../ui.ts';
import { ChangeApplyPanel, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { changeRefusalSentence, isNotConfirmed, readMachine } from '../shell/apply-change.ts';
import { type MachineData, readMachineData } from './machine-data.ts';
import {
  allChosen,
  defaultCandidates,
  losesDefault,
  moveTargets,
  refusedTargets,
  removalChange,
  type Choices,
  type RuntimeChoice,
  runtimesOnLogin,
  stillFit,
} from './remove-login-model.ts';

interface RemoveLoginInUseProps {
  readonly client: RuntimesClient;
  readonly loginId: string;
  /** The login in the words its card says it. */
  readonly name: string;
  readonly onRemoved: () => void;
  readonly onKeep: () => void;
}

interface Was {
  readonly id: string;
  readonly label: string;
}

interface Read {
  readonly data: MachineData;
  readonly machine: MachineView | null;
}

const REMOVE_IT = 'remove';
const keyOf = (choice: RuntimeChoice | undefined): string =>
  choice === undefined ? '' : choice.kind === 'remove' ? REMOVE_IT : `move:${choice.to}`;
const choiceOf = (key: string): RuntimeChoice | undefined =>
  key === '' ? undefined : key === REMOVE_IT ? { kind: 'remove' } : { kind: 'move', to: key.slice('move:'.length) };

export function RemoveLoginInUse({ client, loginId, name, onRemoved, onKeep }: RemoveLoginInUseProps) {
  const changes = useAccountChanges({ client });
  const [read, setRead] = useState<Read | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choices, setChoices] = useState<Choices>(new Map());
  const [newDefault, setNewDefault] = useState('');
  const [staged, setStaged] = useState<AccountChangeView | null>(null);
  // What the daemon said when the move landed and the removal did not: kept on screen after the page is read again.
  const [said, setSaid] = useState<string | null>(null);
  // The page could not be read again: what is on screen may be old, so no choice can be made until it is read.
  const [unread, setUnread] = useState(false);

  const load = useCallback(async (): Promise<Read | null> => {
    try {
      const [data, machine] = await Promise.all([readMachineData(client), readMachine(client).catch(() => null)]);
      const fresh = { data, machine };
      setRead(fresh);
      setFailed(null);
      return fresh;
    } catch (error) {
      setFailed(changeRefusalSentence(error));
      return null;
    }
  }, [client]);
  useEffect(() => {
    void load();
  }, [load]);

  const login: LoginView | undefined = read?.data.credentials.logins.find(each => each.id === loginId);
  const runtimes = read?.data.runtimes.runtimes ?? [];
  const rows = login === undefined ? [] : runtimesOnLogin(login, runtimes);
  const logins = read?.data.credentials.logins ?? [];
  const loginNames = loginWords(runtimes, logins, true);
  const words = runtimeWords(runtimes, logins);
  const sayLogin = (each: LoginView): string => loginNames.get(each.id)?.name ?? each.id;
  // Runtimes Ferretry made by itself from this login go with it, unasked: said here, and by the daemon's own sentence below.
  const madeByFerretry = (login?.usedByDerived ?? []).map(each => words.get(each)?.name ?? each);
  const machineName = read?.data.credentials.machine ?? 'This machine';
  // The login as the Logins page says it; the slot's own name only when the list cannot say.
  const shown = loginNames.get(loginId)?.name ?? name;

  const needsDefault = losesDefault(read?.machine ?? null, rows, choices);
  const candidates = defaultCandidates(runtimes, rows, choices).filter(
    runtime => runtime.name !== read?.machine?.defaultRuntime,
  );
  // Nothing is chosen beforehand, the new default included.
  const defaultPick = needsDefault && candidates.some(c => c.name === newDefault) ? newDefault : '';
  const ready = allChosen(rows, choices) && (!needsDefault || defaultPick !== '');
  const selectId = useId();

  const rowsOf = (fresh: Read): readonly RuntimeView[] => {
    const there = fresh.data.credentials.logins.find(each => each.id === loginId);
    return there === undefined ? [] : runtimesOnLogin(there, fresh.data.runtimes.runtimes);
  };
  /** Keep only the choices that still fit what was just read; a read that failed switches the choices off. */
  const refit = (fresh: Read | null): void => {
    setUnread(fresh === null);
    if (fresh === null) {
      setSaid('The page could not be read again, so what you see may be old. Read it again before you choose.');
      return;
    }
    const freshNames = loginWords(fresh.data.runtimes.runtimes, fresh.data.credentials.logins, true);
    setChoices(
      stillFit(
        rowsOf(fresh),
        fresh.data.credentials.logins,
        loginId,
        choices,
        each => freshNames.get(each.id)?.name ?? each.id,
      ),
    );
  };

  const stage = async (): Promise<void> => {
    setSaid(null);
    // Read right before staging: a runtime another device added, removed or gave the same name again is not guessed at.
    const before = await load();
    if (before === null) {
      refit(null);
      return;
    }
    const was = new Set(rows.map(row => row.id));
    const now = rowsOf(before);
    if (now.length !== was.size || now.some(row => !was.has(row.id))) {
      refit(before);
      setSaid('The runtimes on this login changed while you were looking. Check your choices again.');
      return;
    }
    const result = await changes.stage(removalChange(loginId, now, choices, needsDefault ? defaultPick : undefined));
    if (result.kind === 'staged') {
      setStaged(result.staged);
      return;
    }
    // Refused: read again, keep only the choices that still fit, and ask anew for the rest. The refusal stays as the daemon said it.
    refit(await load());
  };

  /** What is true now, read from the page again after the apply did not remove the login. */
  const sayWhatIsTrue = (before: readonly Was[], fresh: Read | null, held: boolean): string => {
    if (fresh === null)
      return 'The page could not be read again, so what changed is not known. Check the Runtimes page.';
    const now = fresh.data.runtimes.runtimes;
    const names = loginWords(now, fresh.data.credentials.logins, true);
    const parts = before.map(row => {
      const after = now.find(each => each.id === row.id);
      if (after === undefined) return `${row.label} is removed.`;
      if (after.credential.id === loginId) return `${row.label} is still on this login.`;
      return `${row.label} moved to ${names.get(after.credential.id)?.name ?? after.credential.id}.`;
    });
    const still = fresh.data.credentials.logins.some(each => each.id === loginId);
    const login = !still
      ? 'The login is gone.'
      : held
        ? 'The login stays until you allow it.'
        : 'The login is still here.';
    return [...parts, login].join(' ');
  };
  const remove = async (): Promise<void> => {
    if (staged === null) return;
    // The runtimes as the Runtimes page says them, before the apply changes anything.
    const before = rows.map(row => ({ id: row.id, label: words.get(row.name)?.name ?? row.name }));
    const result = await changes.applyStaged(staged);
    // The passkey window closed without a proof: nothing was written, the step stays as it was and the button works again.
    if (isNotConfirmed(result)) return;
    // Only the daemon's own "login removed" is a removal: a held one, a refused one and a lost answer are not.
    const done =
      result.kind === 'applied' && result.outcome.outcome === 'login-changed' && result.outcome.result === 'applied';
    if (done) {
      setStaged(null);
      onRemoved();
      return;
    }
    const held =
      result.kind === 'applied' && result.outcome.outcome === 'login-changed' && result.outcome.result === 'held';
    const daemon =
      result.kind !== 'applied'
        ? result.sentence
        : held
          ? `Not in effect yet: ${(result.outcome.outcome === 'login-changed' ? (result.outcome.sentences ?? []) : []).join('; ')}`
          : '';
    setStaged(null);
    const fresh = await load();
    setSaid(`${daemon === '' ? '' : `${daemon.replace(/[.\s]+$/u, '')}. `}${sayWhatIsTrue(before, fresh, held)}`);
    // Read again and the login is gone: the page says so; the card is told what the read showed, not what the answer said.
    if (fresh !== null && !fresh.data.credentials.logins.some(each => each.id === loginId)) onRemoved();
    else refit(fresh);
  };
  const keep = (): void => {
    changes.clear();
    onKeep();
  };

  if (failed !== null && read === null)
    return (
      <div className="flex flex-col items-start gap-2" data-login-remove-in-use-failed="">
        <p role="alert" className="m-0 text-cell leading-base text-err">
          {failed}
        </p>
        <Button type="button" onClick={keep}>
          Keep it
        </Button>
      </div>
    );
  if (read === null) return <Loading compact kind="page" label="Checking which runtimes use this login…" />;

  // Which of the MOVED runtimes could start afterwards, from the daemon's own dry run (preview.runtimes[].launch).
  const movedRuntimes =
    staged?.change.kind === 'credential.remove' ? Object.keys(staged.change.switchRuntimes ?? {}) : [];
  const afterwards = (staged?.preview.kind === 'apply' ? staged.preview.runtimes : []).filter(each =>
    movedRuntimes.includes(each.name),
  );
  const stuck = afterwards.filter(each => !each.launch.available);

  if (staged !== null)
    return (
      <div role="alert" className="flex w-full flex-col gap-3" data-login-remove-in-use="staged">
        <p className="m-0 text-row font-semibold text-fg">{staged.summary}</p>
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-muted"
          data-login-remove-consequences=""
        >
          {staged.consequences.map(sentence => (
            <li key={sentence}>• {sentence}</li>
          ))}
        </ul>
        {afterwards.length === 0 ? null : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base" data-login-remove-launch="">
            {afterwards.map(each => (
              <li
                key={each.name}
                className={each.launch.available ? 'text-muted' : 'text-err'}
                data-login-remove-launch-row={each.name}
              >
                {each.name}: {each.launch.available ? 'can start after the move.' : each.launch.reason}
              </li>
            ))}
          </ul>
        )}
        {stuck.length === 0 ? null : (
          <p role="alert" className="m-0 text-cell leading-base text-err" data-login-remove-stuck="">
            {stuck.length === 1 ? 'That runtime' : 'Those runtimes'} could not start on the login you picked. Change
            your choices: pick another login, or remove {stuck.length === 1 ? 'it' : 'them'} too.
          </p>
        )}
        <p className="m-0 text-cell leading-base text-muted" data-login-remove-order="">
          The runtimes are changed first. If the login then cannot be removed, that change stays.
        </p>
        <ChangeApplyPanel
          machineName={machineName}
          authority={changes.authority}
          busy={changes.busy}
          busyLabel="Removing…"
          refusal={changes.refusal}
          submitLabel="Remove login"
          variant="danger"
          disabled={stuck.length > 0}
          onSubmit={() => void remove()}
        >
          <Button type="button" disabled={changes.busy} data-login-remove-keep="" onClick={keep}>
            Keep it
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={changes.busy}
            onClick={() => {
              changes.clear();
              setStaged(null);
            }}
          >
            Change choices
          </Button>
        </ChangeApplyPanel>
      </div>
    );

  return (
    <div className="flex w-full min-w-0 flex-col gap-3" data-login-remove-in-use="choose">
      {said === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-login-remove-said="">
          {said}
        </p>
      )}
      <WaitsForYourOk
        daemon={daemonOfClient(client)}
        file={`logins/${loginId}.yaml`}
        onAnswered={() =>
          void load().then(fresh => {
            if (fresh !== null && !fresh.data.credentials.logins.some(each => each.id === loginId)) onRemoved();
            else refit(fresh);
          })
        }
      />
      {rows.length === 0 ? (
        <p className="m-0 text-cell leading-base text-fg" data-login-remove-none="">
          No runtime uses {shown} any more.
        </p>
      ) : (
        <>
          <p className="m-0 text-cell leading-base text-fg" data-login-remove-intro="">
            {rows.length === 1 ? '1 runtime uses' : `${String(rows.length)} runtimes use`} {shown}. Choose what happens
            to {rows.length === 1 ? 'it' : 'each'} before the login goes.
          </p>
          <p className="m-0 text-meta leading-base text-muted" data-login-remove-kind="">
            Only logins of the same kind are offered, because another company has other models.
          </p>
          {madeByFerretry.length === 0 ? null : (
            <p className="m-0 text-meta leading-base text-muted" data-login-remove-made="">
              {madeByFerretry.join(', ')} {madeByFerretry.length === 1 ? 'is' : 'are'} made by Ferretry from this login
              and go with it.
            </p>
          )}
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-login-remove-runtimes="">
            {rows.map(row => {
              const targets = moveTargets(row, logins, loginId, sayLogin);
              const label = words.get(row.name)?.name ?? row.name;
              return (
                <li key={row.id} className="flex min-w-0 flex-col gap-1" data-login-remove-runtime={row.name}>
                  <label htmlFor={`${selectId}-${row.name}`} className="text-cell font-semibold text-fg">
                    {label}
                  </label>
                  {label === row.name ? null : (
                    <span
                      className="min-w-0 break-all font-mono text-meta leading-base text-muted"
                      data-login-remove-runtime-name=""
                    >
                      {row.name}
                    </span>
                  )}
                  <SelectBox
                    id={`${selectId}-${row.name}`}
                    className="max-sm:!min-h-[44px]"
                    label={`What happens to ${label}`}
                    value={keyOf(choices.get(row.id))}
                    disabled={changes.busy || unread}
                    onChange={value => {
                      changes.clear();
                      const next = new Map(choices);
                      const choice = choiceOf(value);
                      if (choice === undefined) next.delete(row.id);
                      else next.set(row.id, choice);
                      setChoices(next);
                    }}
                    options={[
                      { value: '', label: 'Choose…' },
                      ...targets.map(target => ({
                        value: `move:${target.id}`,
                        label: `Move to ${target.name}`,
                      })),
                      { value: REMOVE_IT, label: 'Remove it with this login' },
                    ]}
                  />
                  {targets.length === 0 ? (
                    <span className="text-meta leading-base text-muted" data-login-remove-no-target="">
                      No other login of the same kind is ready.
                      {refusedTargets(row, logins, loginId, sayLogin)
                        .map(name => ` ${name}: its key was refused.`)
                        .join('')}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {needsDefault ? (
        <div className="flex flex-col gap-1" data-login-remove-default="">
          <label htmlFor={`${selectId}-default`} className="text-cell font-semibold text-fg">
            New default runtime
          </label>
          <p className="m-0 text-meta leading-base text-muted">
            {machineName}’s default runtime goes with this login, so new agents need another one.
          </p>
          <SelectBox
            id={`${selectId}-default`}
            className="max-sm:!min-h-[44px]"
            label="New default runtime"
            value={defaultPick}
            disabled={changes.busy || unread}
            onChange={setNewDefault}
            options={[
              { value: '', label: 'Choose…' },
              ...candidates.map(runtime => ({
                value: runtime.name,
                label: words.get(runtime.name)?.name ?? runtime.name,
              })),
            ]}
          />
          {candidates.length === 0 ? (
            <span className="text-meta leading-base text-err" data-login-remove-no-default="">
              No other runtime is left to be the default. Add one first.
            </span>
          ) : null}
        </div>
      ) : null}
      {changes.refusal === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
          {changes.refusal}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px] sm:min-h-0"
          disabled={!ready || changes.busy || unread}
          data-login-remove-check=""
          onClick={() => void stage()}
        >
          {changes.busy ? 'Checking…' : 'Check what this does'}
        </Button>
        {unread ? (
          <Button
            type="button"
            className="min-h-[44px] sm:min-h-0"
            data-login-remove-reread=""
            onClick={() => void load().then(fresh => refit(fresh))}
          >
            Read again
          </Button>
        ) : null}
        <Button type="button" className="min-h-[44px] sm:min-h-0" data-login-remove-keep="" onClick={keep}>
          Keep it
        </Button>
      </div>
    </div>
  );
}
