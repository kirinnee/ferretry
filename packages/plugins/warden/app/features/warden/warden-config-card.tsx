/**
 * Settings › Warden: the form, its Save, and the daemon's answer.
 *
 * The loader takes ONE paired connection and makes a client only for it. Its draft is stamped with the
 * daemon id, so switching paired daemons can never briefly render — or save — the previous daemon's
 * settings, and a late answer from the daemon just left is dropped.
 *
 * A SAVE IS THE OWNER'S OWN ACT. The PATCH carries only what changed, and it is in effect at once unless it loosens something: then the daemon holds the WHOLE save for the owner and answers `held`, and the bar says so. The
 * daemon may still answer with `warnings` — that a loosening change was noted, that an account is
 * unknown — and those are shown verbatim, because the daemon is the one that knows.
 */

import { Loading } from '@ferretry/app/ui';
import { RouteLink } from '../../ui.ts';
import type { WardenAccount, WardenConfig, WardenConfigPatch, WardenConfigView } from '../../wire.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { daemonSettingsHref, SettingFieldset, SettingSavesNote, SettingSaveBar } from '@ferretry/app';
import { configChangeEffect } from '../../hooks/use-config-change-effect.ts';
import { type PickerAccount, readAccountPickerCatalog } from '../../lib/account-picker.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { readWardenPending } from '../../lib/warden-pending.ts';
import { readSpeedups, type SpeedupsView } from '../../lib/speedups.ts';
import { type LoginMark, readLoginMarks } from '../../lib/login-marks.ts';
import type { WardenAutoMoveLogins } from '../../../contract/one-press.ts';
import { useDaemonReach, useWardenClientFactory, type WardenClientFactory } from '../../lib/warden-client-context.tsx';
import type { WardenClient } from '../../lib/warden-client.ts';
import { WardenSettingsForm } from './warden-settings-form.tsx';
import { marksChange, saveLoosens, savePlan, unfinishedLine } from './warden-marks-model.ts';
import {
  hasWardenFormErrors,
  type JevKeyStatus,
  draftOnFreshBase,
  wardenConfigPatchFrom,
  wardenMachineDefaultLogin,
  wardenFormErrors,
} from './warden-settings-model.ts';

/**
 * What the Speed-ups read says about the Jev key, and whether `warden.yaml` names it (`named`, from the settings
 * view). A read that failed is `unknown`, never "missing". A key that is stored but not named is `not_named`: the
 * kernel spends it only once `warden.yaml` names it. A daemon that does not say (`undefined`) is taken as it was.
 */
export const jevKeyStatus = (view: SpeedupsView | 'off' | null, named?: WardenConfigView['jevKey']): JevKeyStatus => {
  if (view === 'off') return { state: 'off' };
  const jev = view?.providers.find((provider: { readonly provider: string }) => provider.provider === 'jev');
  if (view === null || jev === undefined) return { state: 'unknown' };
  const keyUrl = { keyUrl: jev.keyUrl };
  if (view.vault === 'damaged') return { state: 'unknown', ...keyUrl };
  if (jev.set && named === 'not_named') return { state: 'not_named', ...keyUrl };
  return { state: jev.set ? 'set' : 'missing', ...keyUrl };
};

export interface WardenConfigCardProps {
  readonly view: WardenConfigView;
  readonly draft: WardenConfig;
  readonly onChange: (next: WardenConfig) => void;
  readonly jevKey: JevKeyStatus;
  readonly loginOptions?: readonly WardenAccount[];
  /** The runtimes and their models, for the model field (docs/model-catalog.md). */
  readonly runtimes?: readonly PickerAccount[];
  readonly speedupsHref?: string;
  readonly browserHref?: string;
  readonly onNavigate?: (to: string) => void;
  /** "Use stored key": names the Jev key in warden.yaml. Offered only when the key is stored but not named. */
  readonly onUseStoredKey?: () => void;
  readonly namingKey?: boolean;
  readonly saving?: boolean;
  readonly error?: string | null;
  readonly saved?: boolean;
  /** Discard: back to the settings as they are NOW (not as they were when this page last drew). */
  readonly onDiscard?: () => void;
  /**
   * What happened to the last save, as a receipt: the daemon HELD it for the owner (its own answer's `held`). Its words drop
   * "not applied" only once the newest status read says a clear no (`pending` false: allowed or discarded elsewhere); an
   * unreadable status leaves them as they are.
   */
  readonly savedHeld?: boolean;
  /** The sentences the daemon named when it held the last save: a receipt, gone with the next edit. */
  readonly heldSentences?: readonly string[];
  /**
   * `warden.yaml` holds a change for the owner right now (the daemon's own status, read again after a reload, a save and
   * every config change). `undefined`: the status could not be read, so no line is shown rather than a false one.
   */
  readonly pending?: boolean;
  /** Where the owner confirms a waiting change: Settings › Files of this machine. */
  readonly filesHref?: string;
  /** The logins and which are switched on to move ferrets by themselves (this page's draft); absent: no switches. */
  readonly marks?: readonly LoginMark[];
  readonly markOn?: ReadonlySet<string>;
  readonly onMarkChange?: (id: string, next: boolean) => void;
  /**
   * Offers the button "Fill in the recommended values". OFF unless asked: today its whole list is the paid looks (the AI
   * investigation, its effort, Jev), and no question about those is put to the owner until ONE stop holds for every ask to Jev.
   * The login switches and every setting a person changes by hand are not affected.
   */
  readonly fillIn?: boolean;
  /** `marks`: the login marks this Save also changes; the settings patch and the marks go in ONE save. */
  readonly onSave: (patch: WardenConfigPatch, marks?: WardenAutoMoveLogins) => void;
}

/** What the bar says once a save landed and the daemon left it waiting; the line on top carries the rest. */
const WARDEN_SAVE_HELD_WORDS = 'Saved for your approval, not applied.';

/** The same receipt once the newest status read says nothing waits any more (allowed or discarded elsewhere). */
const WARDEN_SAVE_HELD_NOW_WORDS = 'Saved for your approval.';

/** The line on top of the page while a change to these settings waits for the owner. */
const WARDEN_CHANGE_WAITS_WORDS =
  'A change to these settings waits for your yes. Until then the old settings stay in effect.';

export function WardenConfigCard({
  view,
  draft,
  onChange,
  jevKey,
  loginOptions = [],
  runtimes = [],
  speedupsHref,
  browserHref,
  onNavigate,
  onUseStoredKey,
  namingKey = false,
  saving = false,
  error = null,
  saved = false,
  onDiscard,
  savedHeld = false,
  heldSentences = [],
  pending,
  filesHref,
  marks,
  markOn,
  onMarkChange,
  fillIn = false,
  onSave,
}: WardenConfigCardProps) {
  const errors = wardenFormErrors(draft);
  const patch = wardenConfigPatchFrom(view.config, draft);
  const change = marks === undefined || markOn === undefined ? undefined : marksChange(marks, markOn);
  const dirty = Object.keys(patch).length > 0 || change !== undefined;
  const unfinished = unfinishedLine(view.onePress, marks);
  const plan = dirty ? savePlan(view.config, draft, marks ?? [], change) : [];
  const confirms = dirty && saveLoosens(view.config, draft, change);
  return (
    <section
      aria-label="Warden settings"
      className="flex min-w-0 flex-col gap-3"
      data-testid="warden-config-card"
      data-setting-group="Warden settings"
      data-setting-saves="on-save"
    >
      {pending === true && filesHref !== undefined ? (
        <p className="m-0 text-ui text-warn" role="status" data-warden-change-waits="">
          {WARDEN_CHANGE_WAITS_WORDS}{' '}
          <RouteLink
            to={filesHref}
            {...(onNavigate === undefined ? {} : { onNavigate })}
            className="font-semibold text-accent"
          >
            Confirm it in Settings › Files
          </RouteLink>
        </p>
      ) : null}
      {unfinished === undefined ? null : (
        <p className="m-0 text-ui text-warn" role="status" data-warden-unfinished="">
          {unfinished}
        </p>
      )}
      {/* Every control here (the three on/off boxes too) is held until the ONE Save bar below is pressed. */}
      {pending === true ? null : <SettingSavesNote saves="on-save" />}
      {/* Fields are off while a Save is in flight: the answer replaces the whole draft, so a keystroke made meanwhile would be erased. */}
      <SettingFieldset saving={saving}>
        <WardenSettingsForm
          value={draft}
          onChange={onChange}
          jevKey={jevKey}
          errors={errors}
          loginOptions={loginOptions}
          runtimes={runtimes}
          {...(view.login === undefined ? {} : { login: view.login })}
          {...(wardenMachineDefaultLogin(view) === undefined
            ? {}
            : { machineDefault: wardenMachineDefaultLogin(view) })}
          {...(speedupsHref === undefined ? {} : { speedupsHref })}
          {...(browserHref === undefined ? {} : { browserHref })}
          {...(onNavigate === undefined ? {} : { onNavigate })}
          {...(onUseStoredKey === undefined ? {} : { onUseStoredKey })}
          namingKey={namingKey}
          recommended={fillIn}
          savedConfig={view.config}
          {...(marks === undefined ? {} : { marks })}
          {...(markOn === undefined ? {} : { markOn })}
          {...(onMarkChange === undefined ? {} : { onMarkChange })}
        />
      </SettingFieldset>
      <div className={plan.length === 0 ? undefined : 'sticky bottom-0 z-10 bg-bg'} data-warden-save-foot="">
        {plan.length === 0 ? null : (
          <div className="border-t border-border px-panel pt-2 text-meta text-fg" data-warden-save-plan="">
            <p className="m-0 font-semibold">{`Save changes ${plan.length === 1 ? '1 thing' : `${plan.length} things`}:`}</p>
            {/* At most about a third of the window with the bar: a longer list scrolls inside, the count above stays in view. */}
            <ul
              className="m-0 max-h-[22vh] list-disc overflow-y-auto pl-5 shadow-[inset_0_-10px_8px_-8px_rgba(0,0,0,0.3)]"
              data-warden-save-plan-list=""
            >
              {plan.map(line => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {confirms ? <p className="m-0 text-fg-soft">You confirm once with your passkey.</p> : null}
          </div>
        )}
        <SettingSaveBar
          dirty={dirty}
          saving={saving}
          saved={saved && error === null}
          error={error}
          blocked={hasWardenFormErrors(errors) || namingKey}
          saveLabel="Save Warden settings"
          savedWords={
            savedHeld
              ? pending === false
                ? WARDEN_SAVE_HELD_NOW_WORDS
                : WARDEN_SAVE_HELD_WORDS
              : 'Saved — in effect now.'
          }
          onSave={() => onSave(patch, change)}
          onDiscard={() => (onDiscard === undefined ? onChange(view.config) : onDiscard())}
        />
      </div>
      {heldSentences.map((sentence, index) => (
        <p key={sentence} className="m-0 text-ui text-warn">
          {`Held for your approval: ${sentence}`}
          {index === heldSentences.length - 1 && filesHref !== undefined && pending !== false ? (
            <>
              {' '}
              <RouteLink
                to={filesHref}
                {...(onNavigate === undefined ? {} : { onNavigate })}
                className="font-semibold text-accent"
              >
                Review
              </RouteLink>
            </>
          ) : null}
        </p>
      ))}
      {view.warnings.map(warning => (
        <p key={warning} className="m-0 text-ui text-warn">
          {warning}
        </p>
      ))}
    </section>
  );
}

/**
 * What the surface reads besides the Warden's own routes. Each is another plugin's fact, so the shell supplies it
 * (`../../lib/speedups.ts`, `../../lib/account-picker.ts`); a test hands its own.
 */
export interface WardenConfigDeps {
  /** The Speed-ups description of a machine: whether its Jev key is set. */
  readonly speedups: (connection: DaemonConnection) => Promise<SpeedupsView | 'off'>;
  /** The logins the machine has and the models each offers. */
  readonly catalog: (connection: DaemonConnection) => Promise<{ readonly accounts: readonly PickerAccount[] } | 'off'>;
  /**
   * Whether `warden.yaml` has a version held for the owner (`GET /v1/config/status`, a quiet read), or `null` when the
   * status cannot be read: the page then shows no line, never a false one.
   */
  readonly pending: (connection: DaemonConnection) => Promise<boolean | null>;
  /** The logins and their "may move ferrets by itself" marks. Absent: no switches (a test that does not care). */
  readonly marks?: (connection: DaemonConnection) => Promise<readonly LoginMark[] | 'off'>;
  /** Runs `onChange` whenever one of `kinds` moves on the daemon. */
  readonly useConfigChange: (
    daemonId: DaemonConnection['daemonId'],
    kinds: readonly string[],
    onChange: () => void,
  ) => void;
}

/** The reads of Voice and Runtimes through the Warden's own client of the daemon, and the hook that hears the machine change. */
const useRoutedDeps = (): WardenConfigDeps => {
  const reach = useDaemonReach();
  return useMemo(
    () => ({
      speedups: async connection => await readSpeedups(await reach(connection)),
      catalog: async connection => await readAccountPickerCatalog(await reach(connection)),
      pending: async connection => await readWardenPending(await reach(connection)),
      marks: async connection => await readLoginMarks(await reach(connection)),
      useConfigChange: configChangeEffect(reach),
    }),
    [reach],
  );
};

/** The card shows the Warden's settings and whether its Jev key is set in Speed-ups. */
// A runtime or the machine default moving changes which login the Warden resolves, so they refresh it too.
const WARDEN_CARD_KINDS = ['warden', 'speedups', 'machine', 'runtimes', 'credentials'] as const;

interface Loaded {
  readonly daemonId: DaemonConnection['daemonId'];
  readonly client: WardenClient;
  readonly view: WardenConfigView;
  readonly draft: WardenConfig;
  readonly jevKey: JevKeyStatus;
  readonly loginOptions: readonly WardenAccount[];
  /** The runtimes and the models each offers (docs/model-catalog.md), for the model field; empty when unread. */
  readonly runtimes: readonly PickerAccount[];
  /** The logins and their marks as the machine has them, and the switches as this page has them (unsaved edits included). */
  readonly marks: readonly LoginMark[];
  readonly markOn: ReadonlySet<string>;
}

const markSet = (marks: readonly LoginMark[]): ReadonlySet<string> =>
  new Set(marks.filter(login => login.on).map(login => login.id));
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every(id => b.has(id));
const readMarks = async (
  deps: WardenConfigDeps,
  connection: DaemonConnection,
): Promise<readonly LoginMark[] | null> => {
  try {
    const marks = await deps.marks?.(connection);
    return marks === undefined || marks === 'off' ? [] : marks;
  } catch {
    // The switches are an extra: a login list that cannot be read hides them, it never blocks the settings.
    return null;
  }
};

const loginOptionsOf = (
  view: WardenConfigView,
  status: { readonly failover?: { readonly accounts: readonly { readonly agent: string }[] } | undefined } | null,
): readonly WardenAccount[] =>
  (view.login?.available ?? status?.failover?.accounts.map(account => account.agent) ?? []).map(agent => ({ agent }));

const reasonOf = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/** Live, daemon-bound loader used by Settings. It owns no module cache: daemon A's settings never reach B. */
export function WardenConfigSurface({
  connection,
  createClient: injectedClient,
  unavailable = 'hide',
  onNavigate,
  deps: injectedDeps,
}: {
  readonly connection: DaemonConnection;
  readonly createClient?: WardenClientFactory;
  /** Settings needs an explicit unavailable state, so a failed read never looks like a default policy. */
  readonly unavailable?: 'hide' | 'message';
  /** Test and harness seam; production reads through the shell. */
  readonly deps?: WardenConfigDeps;
  readonly onNavigate?: (to: string) => void;
}) {
  // The plugin client of the daemon unless a test or the harness hands one in.
  const routedClient = useWardenClientFactory();
  const createClient = injectedClient ?? routedClient;
  const routedDeps = useRoutedDeps();
  const deps = injectedDeps ?? routedDeps;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // What happened to the LAST save, as a receipt: the daemon held it for the owner (its answer's own `held`) or it took
  // effect. It stays true after a yes, a no or a newer edit elsewhere, and goes with the next edit. No status read touches it.
  const [savedHeld, setSavedHeld] = useState(false);
  const [heldWords, setHeldWords] = useState<readonly string[]>([]);
  // "Use stored key" is running. Reset with the connection, as saving is: a late answer of the old one never ends it.
  const [naming, setNaming] = useState(false);
  // The daemon's own word on whether warden.yaml holds a change, from the newest status read only; `null`: not readable, so no line.
  const [pending, setPending] = useState<boolean | null>(null);
  const [loadFailure, setLoadFailure] = useState<DaemonConnection['daemonId'] | null>(null);
  // One number per mount or connection (not the daemon id: A, then B, then A again is three generations). Every late answer
  // — status, save answer, save error, the end of a save, the reread after a change — checks it before it lands.
  const generation = useRef(0);
  // One number per status read: only the newest STARTED read is applied.
  const statusRead = useRef(0);
  const saveRunning = useRef(false);
  const namingRunning = useRef(false);
  const rereadAfterSave = useRef(false);
  // One number per settings read: a read started before a Save never lands over the Save's answer.
  const configRead = useRef(0);
  // A change event that arrived before the first load answered is read once the settings are there.
  const eventDuringLoad = useRef(false);

  /** Reads whether `warden.yaml` holds a change, on its own (never inside the login and model lists). */
  const refreshStatus = useCallback(() => {
    const mine = generation.current;
    statusRead.current += 1;
    const read = statusRead.current;
    void deps
      .pending(connectionRef.current)
      .catch(() => null)
      .then(held => {
        if (generation.current !== mine || statusRead.current !== read) return;
        setPending(held);
      });
  }, [deps]);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` is a test seam handed in once; its functions must not restart the load
  useEffect(() => {
    let current = true;
    generation.current += 1;
    statusRead.current += 1;
    saveRunning.current = false;
    rereadAfterSave.current = false;
    namingRunning.current = false;
    setLoaded(null);
    setError(null);
    setSaved(false);
    setSavedHeld(false);
    setHeldWords([]);
    eventDuringLoad.current = false;
    setNaming(false);
    configRead.current += 1;
    setSaving(false);
    setLoadFailure(null);
    setPending(null);
    refreshStatus();
    void createClient(connection)
      .then(async client => {
        const [view, status, speedups, runtimes, loginMarks] = await Promise.all([
          client.config(),
          client.status().catch(() => null),
          deps.speedups(connection).catch(() => null),
          // The model field lists the chosen login's catalog; without the list it is a plain text box.
          deps.catalog(connection).then(
            catalog => (catalog === 'off' ? [] : catalog.accounts),
            () => [],
          ),
          readMarks(deps, connection),
        ]);
        if (!current) return;
        setLoaded({
          daemonId: connection.daemonId,
          client,
          view,
          draft: view.config,
          jevKey: jevKeyStatus(speedups, view.jevKey),
          // Every login this machine has, so a Warden with none chosen yet can be given one; without the list,
          // the ones in its failover order.
          loginOptions: loginOptionsOf(view, status),
          runtimes,
          marks: loginMarks ?? [],
          markOn: markSet(loginMarks ?? []),
        });
        // A change that arrived while the first read was under way is read once, now that the settings are here.
        if (eventDuringLoad.current) {
          eventDuringLoad.current = false;
          reread(client, connection.daemonId);
        }
      })
      .catch(() => {
        if (current) setLoadFailure(connection.daemonId);
      });
    return () => {
      current = false;
      generation.current += 1;
    };
  }, [connection, createClient]);

  // Changed anywhere else — another device, `fy`, a hand edit of warden.yaml, a key added in
  // Speed-ups — and read again without blanking the card. An unsaved edit is kept: only a draft that
  // still matches what was on screen follows the machine's new settings.
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const reread = useCallback(
    (client: WardenClient, daemonId: DaemonConnection['daemonId']) => {
      const mine = generation.current;
      configRead.current += 1;
      const read = configRead.current;
      void Promise.all([
        client.config(),
        deps.speedups(connectionRef.current).catch(() => null),
        deps.catalog(connectionRef.current).then(
          catalog => (catalog === 'off' ? [] : catalog.accounts),
          () => null,
        ),
        readMarks(deps, connectionRef.current),
      ])
        .then(([view, speedups, runtimes, loginMarks]) => {
          if (generation.current !== mine || configRead.current !== read) return;
          setLoaded(current => {
            if (current === null || current.daemonId !== daemonId) return current;
            return {
              ...current,
              view,
              draft: draftOnFreshBase(current.view.config, current.draft, view.config),
              jevKey: jevKeyStatus(speedups, view.jevKey),
              loginOptions: loginOptionsOf(view, null),
              runtimes: runtimes ?? current.runtimes,
              ...(loginMarks === null
                ? {}
                : {
                    marks: loginMarks,
                    // An unsaved switch is kept: only switches that still match what was on screen follow the machine.
                    markOn: sameSet(current.markOn, markSet(current.marks)) ? markSet(loginMarks) : current.markOn,
                  }),
            };
          });
        })
        .catch(() => undefined);
    },
    [deps],
  );
  deps.useConfigChange(connection.daemonId, WARDEN_CARD_KINDS, () => {
    const before = loadedRef.current;
    if (before === null || before.daemonId !== connection.daemonId) {
      eventDuringLoad.current = true;
      refreshStatus();
      return;
    }

    // Allowed or discarded elsewhere: the status says so on its own, whatever is typed in the form.
    refreshStatus();
    // A save under way answers with what it read BEFORE this change; the reread waits for that answer to land.
    if (saveRunning.current) {
      rereadAfterSave.current = true;
      return;
    }
    reread(before.client, before.daemonId);
  });

  const save = useCallback(
    async (state: Loaded, patch: WardenConfigPatch, marksToSave?: WardenAutoMoveLogins) => {
      const mine = generation.current;
      if (namingRunning.current) return;
      saveRunning.current = true;
      let failed = false;
      configRead.current += 1;
      setSaving(true);
      setError(null);
      try {
        const answer = await state.client.updateConfig(
          patch,
          marksToSave === undefined ? undefined : { autoMoveLogins: marksToSave },
        );
        // What each mark IS now (a held one is not in effect): read again, and the switches follow the machine.
        const after = marksToSave === undefined ? null : await readMarks(deps, connectionRef.current);
        // An edit that loosens what the warden may do or spend waits for the owner; the daemon names each one.
        const view = {
          ...answer,
          warnings: answer.warnings,
        };
        if (generation.current !== mine) return;
        setLoaded({
          ...state,
          view,
          draft: view.config,
          ...(after === null ? {} : { marks: after, markOn: markSet(after) }),
        });
        setSaved(true);
        setSavedHeld((answer.held ?? []).length > 0);
        setHeldWords(answer.held ?? []);
      } catch (cause) {
        failed = true;
        if (generation.current === mine) setError(reasonOf(cause));
      } finally {
        if (generation.current === mine) {
          saveRunning.current = false;
          setSaving(false);
          // What the daemon holds now, asked again; and a change that arrived meanwhile is read after the answer landed.
          refreshStatus();
          // A failed Save dropped the read that was under way (starting it did): read again whether or not an event came.
          if (rereadAfterSave.current || failed) {
            rereadAfterSave.current = false;
            reread(state.client, state.daemonId);
          }
        }
      }
    },
    [refreshStatus, reread, deps],
  );

  // "Use stored key": names the Jev key in warden.yaml. It sends nothing and reads no value; the daemon either puts the
  // line into effect (the owner) or holds it for the owner and says so in `held`, which is shown, never hidden.
  const nameStoredKey = useCallback(async (state: Loaded) => {
    const mine = generation.current;
    if (saveRunning.current) return;
    namingRunning.current = true;
    setNaming(true);
    setError(null);
    try {
      const answer = await state.client.nameJevKey();
      if (generation.current !== mine) return;
      const warnings = [...answer.warnings];
      setHeldWords(answer.held ?? []);
      setLoaded(current => {
        if (current === null || current.daemonId !== state.daemonId) return current;
        const named = answer.jevKey === 'named' && current.jevKey.state === 'not_named';
        return {
          ...current,
          view: { ...current.view, warnings },
          jevKey: named ? { ...current.jevKey, state: 'set' } : current.jevKey,
        };
      });
    } catch (cause) {
      if (generation.current === mine) setError(reasonOf(cause));
    } finally {
      if (generation.current === mine) {
        namingRunning.current = false;
        setNaming(false);
      }
    }
  }, []);

  if (loaded === null || loaded.daemonId !== connection.daemonId) {
    if (unavailable === 'message' && loadFailure === connection.daemonId)
      return (
        <section className="kt-panel p-panel" role="status" aria-label="Warden settings unavailable">
          <h3 className="m-0 text-row font-semibold text-fg">Warden settings unavailable</h3>
          <p className="mb-0 mt-1 text-cell leading-base text-muted">
            This daemon did not provide its Warden settings. No controls are shown because a change cannot be confirmed
            here.
          </p>
        </section>
      );
    // Settings and the setup step wait for the daemon's answer, which can be held for a passkey confirmation (the carrier asks
    // for it at the request): say so, never draw an empty step. The step-up itself is not touched here.
    if (unavailable === 'message')
      return (
        <section className="kt-panel p-panel" aria-label="Reading the Warden settings">
          <Loading compact kind="page" label="Reading the Warden’s settings…" />
          <p className="mb-0 mt-1 text-cell leading-base text-muted">
            If this device asks you to confirm it’s you, confirm it to see them. The settings appear here as soon as the
            daemon answers.
          </p>
        </section>
      );
    return null;
  }
  return (
    <WardenConfigCard
      view={loaded.view}
      draft={loaded.draft}
      onChange={draft => {
        // On the CURRENT state: a refresh queued while somebody types keeps its fresh values; only this edit is laid on them.
        const rendered = loaded.draft;
        setLoaded(current =>
          current === null ? current : { ...current, draft: draftOnFreshBase(rendered, draft, current.draft) },
        );
        setSaved(false);
        setSavedHeld(false);
        setHeldWords([]);
      }}
      jevKey={loaded.jevKey}
      loginOptions={loaded.loginOptions}
      runtimes={loaded.runtimes}
      speedupsHref={daemonSettingsHref(connection.daemonId, 'voice', 'speedups')}
      browserHref={daemonSettingsHref(connection.daemonId, 'browsers', 'browser')}
      {...(onNavigate === undefined ? {} : { onNavigate })}
      marks={loaded.marks}
      markOn={loaded.markOn}
      onMarkChange={(id, next) => {
        setLoaded(current => {
          if (current === null) return current;
          const markOn = new Set(current.markOn);
          if (next) markOn.add(id);
          else markOn.delete(id);
          return { ...current, markOn };
        });
        setSaved(false);
        setSavedHeld(false);
        setHeldWords([]);
      }}
      onDiscard={() => {
        setLoaded(current =>
          current === null ? current : { ...current, draft: current.view.config, markOn: markSet(current.marks) },
        );
        // The refusal belongs to the draft being put back: a clean bar must not keep it.
        setError(null);
        setSaved(false);
        setSavedHeld(false);
        setHeldWords([]);
      }}
      onUseStoredKey={() => void nameStoredKey(loaded)}
      namingKey={naming}
      saving={saving}
      error={error}
      saved={saved}
      savedHeld={savedHeld}
      heldSentences={heldWords}
      pending={pending === null ? undefined : pending}
      filesHref={daemonSettingsHref(connection.daemonId, 'kernel', 'files')}
      onSave={(patch, marksToSave) => void save(loaded, patch, marksToSave)}
    />
  );
}
