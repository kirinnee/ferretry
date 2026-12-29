/**
 * SETTINGS › GENERAL › PLUGINS: every plugin this machine has, with a switch for each one that can be turned off.
 *
 * The page reads what the machine runs now (`GET /v1/plugins`), joins it with what this app was built with (titles, who
 * needs whom), and turns a plugin on or off through `POST /v1/plugins/switch`. The machine picks its plugins when it starts,
 * so a switch changes nothing until a restart: the page says so with a banner naming what starts and stops, offers
 * "Restart now" (`POST /v1/daemon/restart`, the Updates plugin's), and then watches the machine come back until it runs the
 * new set. It is never silent: restarting, applied, refused and waiting for a yes are each said in words.
 * A passkey, when the machine asks for one, is raised by the shell around the call: the press is then in effect at once.
 *
 * Only a press made while something ELSE already waits in `plugins.yaml` is held. The page then shows ALL that waits, who made
 * it, and a Confirm. It also FOLLOWS THE FILE (`./lib/file.ts`): what is allowed or refused elsewhere, and what waits for a
 * restart after a reload, is read from the machine, not remembered.
 */
import {
  Button,
  isCarrierOutage,
  PanelSlot,
  PluginSign,
  type PluginFacts,
  SettingGroup,
  SettingRow,
  SettingSwitch,
  useCompiledPlugins,
  usePluginFacts,
  useViewPlace,
} from '@ferretry/app';
import { ActionRow, Loading } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { terminalLine } from '../../contract/terminal-line.ts';
import { confirmHeld } from '../config-files/api.ts';
import { ConfirmButton, type ConfirmState, IDLE } from '../config-files/confirm-button.tsx';
import { useConfigChanges } from '../config-files/use-config-changes.ts';
import type { KernelClient } from '../lib/client.ts';
import { reasonOf } from '../lib/client.ts';
import { PLUGINS_FILE, readPluginsFile } from './lib/file.ts';
import { type CompiledPlugin, neededByWords, type PluginRow, buildRows, runningOf } from './lib/rows.ts';
import { sessionFor } from './lib/session.ts';
import { iconOf, PLUGIN_INITIALS } from './lib/signs.ts';
import { stateWord } from './lib/state-words.ts';
import {
  bannerOf,
  confirmAnswer,
  confirmBody,
  confirmedBody,
  confirmQuestion,
  type Direction,
  HELD_HEAD,
  HELD_REST,
  needsConfirmOf,
  type NeedsConfirm,
  restartRefusal,
  restartWords,
  switchRefusal,
  type SwitchState,
  targetOf,
  wayWords,
} from './lib/switch.ts';
import { type PluginSwitchAnswer, PluginSwitchAnswerSchema } from '../../contract/plugin-switch.ts';

/** How often the page asks a restarting machine what it runs, and when it says the wait is long. */
const POLL_MS = 2_000;
const SLOW_AFTER_MS = 60_000;

/** The tab, drawn from plain values so every state can be rendered without a daemon. */
export interface PluginsViewProps {
  readonly rows: readonly PluginRow[];
  readonly state: SwitchState;
  /** The plugin whose switch is being sent. */
  readonly busy?: string;
  /** A switch that takes others along, waiting for the person to say yes. */
  readonly confirm?: NeedsConfirm;
  /** A refusal or a failure, in a sentence. */
  readonly problem?: string;
  /** The refusal of a restart, in a sentence (it says how to restart by hand). */
  readonly restartProblem?: string;
  /** The restart has taken a long time. */
  readonly slow?: boolean;
  /** Where the Confirm of what waits stands. */
  readonly confirming?: ConfirmState;
  /** The person says yes to all that waits in the file. */
  readonly onConfirmHeld: () => void;
  readonly onSwitch: (id: string, to: Direction) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly onRestart: () => void;
  readonly onDismiss: () => void;
  /** What the app's loader knows of each plugin the machine lists (its reason when stopped, a screen that cannot show), by id. */
  readonly facts?: ReadonlyMap<string, PluginFacts>;
  /** What must be said first about the machine's list (Plugin Host's `plugins.notice`); nothing when the slot is empty. */
  readonly notice?: ReactNode;
  /** Plugins added by the person (Plugin Host's `plugins.more`): drawn between the switches and the always-on group. */
  readonly more?: ReactNode;
}

export function PluginsSettingsView({
  rows,
  state,
  busy,
  confirm,
  problem,
  restartProblem,
  slow = false,
  confirming = IDLE,
  onConfirmHeld,
  onSwitch,
  onConfirm,
  onCancel,
  onRestart,
  onDismiss,
  facts,
  notice,
  more,
}: PluginsViewProps) {
  const titleOf = (id: string): string => rows.find(row => row.id === id)?.title ?? id;
  const banner = bannerOf(state);
  const optional = rows.filter(row => !row.core);
  const core = rows.filter(row => row.core);
  return (
    <section className="flex min-w-0 flex-col gap-3" aria-label="Plugins" data-plugins="">
      <p className="m-0 px-1 text-cell leading-base text-muted">
        Turn parts of Ferretry on or off for this machine. A change starts after a restart.
      </p>
      {banner.kind === 'restart' ? (
        <div
          role="status"
          data-plugins-banner="restart"
          className="sticky top-0 z-10 flex flex-col gap-2 kt-panel p-panel"
        >
          <p className="m-0 text-ui font-semibold text-fg">Restart to apply</p>
          <p className="m-0 text-cell leading-base text-fg">{restartWords(banner, titleOf)}</p>
          <p className="m-0 text-meta leading-base text-muted">Running ferrets keep running through the restart.</p>
          {restartProblem === undefined ? null : (
            <p role="alert" className="m-0 text-meta font-semibold text-err">
              {restartProblem}
            </p>
          )}
          <Button type="button" variant="primary" className="min-h-[44px] self-start" onClick={onRestart}>
            Restart now
          </Button>
        </div>
      ) : null}
      {banner.kind === 'restarting' ? (
        <div
          role="status"
          data-plugins-banner="restarting"
          className="sticky top-0 z-10 flex flex-col gap-2 kt-panel p-panel"
        >
          <p className="m-0 text-ui font-semibold text-fg">Restarting…</p>
          <p className="m-0 text-cell leading-base text-fg">{restartWords(banner, titleOf)}</p>
          <p className="m-0 text-meta leading-base text-muted">
            {slow
              ? 'This is taking longer than usual. This page keeps checking. If it never finishes, restart it on the machine: fy daemon restart'
              : 'This page checks by itself and says when it is done.'}
          </p>
        </div>
      ) : null}
      {banner.kind === 'applied' ? (
        <div
          role="status"
          data-plugins-banner="applied"
          className="sticky top-0 z-10 flex flex-wrap items-center gap-2 kt-panel p-panel"
        >
          <p className="m-0 text-ui font-semibold text-ok">Applied</p>
          <p className="m-0 text-cell text-fg">This machine now runs the plugins you chose.</p>
          <Button type="button" className="min-h-[44px]" onClick={onDismiss}>
            Done
          </Button>
        </div>
      ) : null}
      {confirm === undefined || state.phase === 'restarting' ? null : (
        <div
          role="alertdialog"
          aria-label={confirmQuestion(confirm, titleOf)}
          data-plugins-confirm=""
          className="flex flex-col gap-2 kt-panel p-panel"
        >
          <p className="m-0 text-ui font-semibold text-fg">{confirmQuestion(confirm, titleOf)}</p>
          <p className="m-0 text-cell leading-base text-fg">{confirmBody(confirm, titleOf)}</p>
          <ActionRow
            primary={
              <Button type="button" variant="primary" onClick={onConfirm}>
                {confirmAnswer(confirm, titleOf)}
              </Button>
            }
            secondary={
              <Button type="button" onClick={onCancel}>
                Cancel
              </Button>
            }
          />
        </div>
      )}
      {notice}
      {state.held === undefined ? null : (
        <div role="status" data-plugins-held="" className="flex min-w-0 flex-col gap-2 kt-panel p-panel">
          <p className="m-0 text-ui font-semibold text-fg">{HELD_HEAD}</p>
          <p className="m-0 text-cell leading-base text-fg">{HELD_REST}</p>
          <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5">
            {state.held.changes.map(change => (
              <li key={change} className="break-words text-cell leading-base text-fg">
                {terminalLine(change)}
              </li>
            ))}
          </ul>
          {state.held.madeBy === undefined ? null : (
            <p className="m-0 break-words text-meta leading-base text-muted" data-plugins-held-author="">
              {state.held.madeBy}
            </p>
          )}
          {state.held.etag === undefined ? null : (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <ConfirmButton state={confirming} name={PLUGINS_FILE} onConfirm={onConfirmHeld} />
            </div>
          )}
        </div>
      )}
      {problem === undefined ? null : (
        <p role="alert" className="m-0 px-1 text-cell font-semibold text-err">
          {problem}
        </p>
      )}
      <SettingGroup label="Plugins">
        {optional.map(row => (
          <PluginRowView
            key={row.id}
            row={row}
            state={state}
            busy={busy === row.id || state.phase === 'restarting'}
            facts={facts?.get(row.id)}
            onSwitch={onSwitch}
          />
        ))}
      </SettingGroup>
      {more}
      {core.length === 0 ? null : (
        // The parts that cannot be turned off have no switch to draw, not a dead one: a group of their own, folded.
        <details className="min-w-0" data-plugins-always-on="">
          <summary className="flex min-h-[44px] cursor-pointer items-center px-1 text-ui font-semibold text-fg">
            Show the parts that are always on
          </summary>
          <SettingGroup label="Always on">
            {core.map(row => (
              <PluginRowView
                key={row.id}
                row={row}
                state={state}
                busy={false}
                facts={facts?.get(row.id)}
                onSwitch={onSwitch}
              />
            ))}
          </SettingGroup>
        </details>
      )}
    </section>
  );
}

function PluginRowView({
  row,
  state,
  busy,
  facts,
  onSwitch,
}: {
  readonly row: PluginRow;
  readonly state: SwitchState;
  readonly busy: boolean;
  readonly facts: PluginFacts | undefined;
  readonly onSwitch: (id: string, to: Direction) => void;
}) {
  const needed = neededByWords(row);
  const way = row.on === undefined ? undefined : wayWords(state, row.id, row.on);
  const word = stateWord({
    on: row.on,
    target: row.on === undefined ? undefined : targetOf(state, row.id, row.on),
    way,
    facts,
  });
  const note = [
    word,
    needed,
    row.on === undefined && !row.core ? 'This machine does not report it.' : undefined,
  ].filter((line): line is string => line !== undefined);
  return (
    <SettingRow
      name={row.title}
      leading={<PluginSign name={PLUGIN_INITIALS[row.id] ?? row.title} icon={iconOf(row.id)} />}
      {...(row.purpose === undefined ? {} : { hint: row.purpose })}
      dataAttributes={{ 'data-plugin': row.id }}
      control={labelId =>
        row.core || row.on === undefined ? null : (
          <span className="flex flex-1 justify-end" data-plugin-control="">
            <SettingSwitch
              checked={targetOf(state, row.id, row.on)}
              labelledBy={labelId}
              disabled={busy}
              onChange={next => onSwitch(row.id, next ? 'on' : 'off')}
            />
          </span>
        )
      }
    >
      {note.length === 0 ? null : (
        <p
          // A row with no line of its own under the name draws its state words close under it, not a row's height away.
          className={`m-0 pb-3 pl-[calc(var(--pad-panel)+2.5rem)] pr-1 text-meta leading-base text-muted${row.purpose === undefined ? ' -mt-3' : ''}`}
          data-plugin-note=""
        >
          {note.join(' ')}
        </p>
      )}
    </SettingRow>
  );
}

const compiledOf = (entries: ReturnType<typeof useCompiledPlugins>): readonly CompiledPlugin[] =>
  entries.map(entry => ({ id: entry.id, title: entry.title, core: entry.core, manifest: entry.manifest }));

/** The tab: reads the machine, sends each press, and watches a restart through. */
export function PluginsSettings({
  client,
  pollMs = POLL_MS,
  slowAfterMs = SLOW_AFTER_MS,
}: {
  readonly client: KernelClient;
  /** How often a restarting machine is asked, and when the wait is called long (a test makes both short). */
  readonly pollMs?: number;
  readonly slowAfterMs?: number;
}) {
  const place = useViewPlace();
  const session = useMemo(() => sessionFor(place?.daemon ?? ''), [place?.daemon]);
  const state = useSyncExternalStore(session.subscribe, session.get, session.get);
  const compiled = useCompiledPlugins();
  const [running, setRunning] = useState<ReadonlyMap<string, boolean> | undefined>(undefined);
  const [readProblem, setReadProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [confirm, setConfirm] = useState<NeedsConfirm | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [restartProblem, setRestartProblem] = useState<string | undefined>(undefined);
  const [slow, setSlow] = useState(false);
  const [confirming, setConfirming] = useState<ConfirmState>(IDLE);

  const read = useCallback(async (): Promise<ReadonlyMap<string, boolean> | undefined> => {
    const next = runningOf(await client.call('GET /v1/plugins'));
    if (next !== undefined) {
      setRunning(next);
      session.dispatch({ kind: 'running', running: next });
    }
    return next;
  }, [client, session]);

  // Which reading of the file is the newest: one that a later press or a later reading overtook says nothing.
  const newest = useRef(0);
  const follow = useCallback(async (): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    const now = await read();
    if (now === undefined) return;
    // A device that may not read the file still has the page, with what its own presses answered.
    const file = await readPluginsFile(client).catch(() => undefined);
    if (file === undefined || mine !== newest.current) return;
    session.dispatch({ kind: 'file', ...file, running: now });
  }, [client, read, session]);

  useEffect(() => {
    follow().catch((cause: unknown) => setReadProblem(reasonOf(cause)));
  }, [follow]);
  const followQuietly = useCallback((): void => void follow().catch(() => undefined), [follow]);
  useConfigChanges(client, followQuietly, PLUGINS_FILE);

  // A restart is on: ask what the machine runs until it is the new set. Down and coming back, the asks fail or wait.
  const restarting = state.phase === 'restarting';
  useEffect(() => {
    if (!restarting) return;
    let live = true;
    const started = Date.now();
    const poll = async (): Promise<void> => {
      while (live) {
        await new Promise<void>(resolve => setTimeout(resolve, pollMs));
        if (!live) return;
        try {
          await read();
        } catch {
          // The machine is down or coming back: that is what a restart is.
        }
        if (live) setSlow(Date.now() - started > slowAfterMs);
      }
    };
    void poll();
    return () => {
      live = false;
    };
  }, [restarting, read, pollMs, slowAfterMs]);

  const send = useCallback(
    async (id: string, to: Direction, body: Readonly<Record<string, unknown>>): Promise<void> => {
      setBusy(id);
      setProblem(undefined);
      setConfirm(undefined);
      setConfirming(IDLE);
      newest.current += 1;
      try {
        const answer: PluginSwitchAnswer = PluginSwitchAnswerSchema.parse(
          await client.call('POST /v1/plugins/switch', { body }),
        );
        newest.current += 1;
        session.dispatch({ kind: 'answered', plugin: id, answer });
        followQuietly();
      } catch (cause) {
        const needs = needsConfirmOf(id, to, cause);
        if (needs === undefined)
          setProblem(switchRefusal(id, to, compiled.find(entry => entry.id === id)?.title ?? id, cause));
        else setConfirm(needs);
      } finally {
        setBusy(undefined);
      }
    },
    [client, compiled, followQuietly, session],
  );

  /** A yes to exactly what the panel shows (its etag). What then differs from what runs is read from the file. */
  const confirmWaiting = useCallback(async (): Promise<void> => {
    const etag = session.get().held?.etag;
    if (etag === undefined) return;
    setConfirming({ status: 'busy' });
    const sentence = await confirmHeld(client, { path: PLUGINS_FILE, etag });
    setConfirming(sentence === null ? IDLE : { status: 'failed', sentence });
    followQuietly();
  }, [client, followQuietly, session]);

  const restart = useCallback(async (): Promise<void> => {
    setRestartProblem(undefined);
    setSlow(false);
    // A question left open when the restart is pressed must not be answerable while the machine restarts.
    setConfirm(undefined);
    session.dispatch({ kind: 'restarting' });
    try {
      await client.call('POST /v1/daemon/restart');
    } catch (cause) {
      // The machine may stop before its answer reaches this page: a call that died on the carrier is not a refusal. The
      // restart is on, and the poll below says when the machine is back.
      if (isCarrierOutage(cause)) return;
      session.dispatch({ kind: 'restart-refused' });
      setRestartProblem(restartRefusal(cause));
    }
  }, [client, session]);

  // What the app's loader knows of each plugin, and which ones were ADDED (they are Plugin Host's group, not a row with a switch).
  const loaded = usePluginFacts(place?.daemon ?? '');
  const facts = useMemo(() => new Map(loaded.plugins.map(entry => [entry.id, entry])), [loaded.plugins]);
  const rows = useMemo(
    () => buildRows(compiledOf(compiled), running).filter(row => facts.get(row.id)?.added !== true),
    [compiled, running, facts],
  );
  const daemon = place?.daemon;
  // Plugin Host fills these two (its `ui.panels`); with it off nothing stands there and the switches work as they did.
  const notice = daemon === undefined ? undefined : <PanelSlot daemon={daemon} slot="plugins.notice" quietWhenOff />;
  const more = daemon === undefined ? undefined : <PanelSlot daemon={daemon} slot="plugins.more" quietWhenOff />;
  if (running === undefined)
    return readProblem === undefined ? (
      <Loading kind="page" label="Reading the plugins…" />
    ) : (
      <p role="alert" className="m-0 px-1 text-cell font-semibold text-err">
        {readProblem}
      </p>
    );
  return (
    <PluginsSettingsView
      rows={rows}
      facts={facts}
      notice={notice}
      more={more}
      state={state}
      slow={slow}
      confirming={confirming}
      onConfirmHeld={() => void confirmWaiting()}
      {...(busy === undefined ? {} : { busy })}
      {...(confirm === undefined ? {} : { confirm })}
      {...(problem === undefined ? {} : { problem })}
      {...(restartProblem === undefined ? {} : { restartProblem })}
      onSwitch={(id, to) => void send(id, to, { id, to })}
      onConfirm={() => {
        if (confirm !== undefined) void send(confirm.plugin, confirm.to, confirmedBody(confirm));
      }}
      onCancel={() => setConfirm(undefined)}
      onRestart={() => void restart()}
      onDismiss={() => session.dispatch({ kind: 'dismissed' })}
    />
  );
}
