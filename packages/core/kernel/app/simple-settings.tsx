/**
 * SETTINGS › GENERAL › SIMPLE MODE: one switch that turns every plugin off but the core and the chat set (just a chat,
 * nothing else). It edits the one `simple:` key of `config/plugins.yaml` through the ordinary configuration-file routes
 * (the same door `fy daemon simple` uses): turning it ON tightens and is written at once; turning it OFF loosens, so
 * the daemon holds it until the owner confirms it, which this tab offers. The daemon picks its plugins at boot, so the
 * row says a restart makes it real and how to do it (`fy daemon restart`: the one restart action in the app is the Updates
 * plugin's, which is not in the chat set and which this kernel tab may not consume). Turning it ON first shows what goes off and what stays (`GET /v1/plugins/simple`, the same list
 * `fy daemon simple on` prints). The pure rules (`simpleModeOf`, `switchedSimpleText`) are the contract's, not this
 * file's.
 */
import { daemonOfClient, SettingGroup, SettingRow, SettingSwitch } from '@ferretry/app';
import { Button, Dialog, WaitsForYourOk } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import {
  type SimpleModePlan,
  SimpleModePlanSchema,
  simpleModeOf,
  switchedSimpleText,
} from '../contract/plugin-switch.ts';
import { readConfigFile, reasonOf, writeConfigFile } from './config-files/api.ts';
import type { KernelClient } from './lib/client.ts';

const PLUGINS_FILE = 'plugins.yaml';

interface Reading {
  /** What the file says now (in effect). */
  readonly on: boolean;
  readonly etag: string;
}

async function read(client: KernelClient): Promise<Reading> {
  const file = await readConfigFile(client, PLUGINS_FILE);
  return { on: simpleModeOf(file.text) === true, etag: file.etag };
}

/** The tab, drawn from plain values so every state can be rendered without a daemon. */
export function SimpleSettingsView({
  on,
  busy,
  problem,
  waits,
  plan,
  restart,
  onToggle,
  onPlanConfirm,
  onPlanCancel,
}: {
  readonly on: boolean;
  readonly busy: boolean;
  readonly problem?: string;
  /** The one line for an edit that waits for the person's OK (`WaitsForYourOk`): its Decide opens the Requests window. */
  readonly waits?: ReactNode;
  /** The confirm for turning simple mode on: what goes off and what stays. */
  readonly plan?: SimpleModePlan;
  /** A write is waiting for a restart: the tab says how to do it. */
  readonly restart?: boolean;
  readonly onToggle: (next: boolean) => void;
  readonly onPlanConfirm?: () => void;
  readonly onPlanCancel?: () => void;
}) {
  return (
    <div data-simple-mode={on ? 'on' : 'off'}>
      <SettingGroup label="Simple mode" settingId="simple-mode" saves="now">
        <SettingRow
          settingId="simple-mode-switch"
          name="Just a chat"
          hint={
            on
              ? 'On: only the core and the chat set run. Everything else is off.'
              : 'Off: every plugin you have on runs.'
          }
          explanation={
            <>
              Turns off every plugin, built-in ones too, and keeps what a chat needs: the chat screen, the coding-agent
              adapters, logins, runtimes and accounts, and pairing a device. Asks still reach you in the chat. Other
              devices keep connecting. It takes effect when the daemon restarts (<code>fy daemon restart</code>);
              turning it off again waits for your confirmation.
            </>
          }
          control={labelId => <SettingSwitch checked={on} onChange={onToggle} labelledBy={labelId} disabled={busy} />}
        />
      </SettingGroup>
      {waits}
      {restart !== true ? null : (
        <section
          className="kt-panel kt-panel--flat py-panel flex flex-wrap items-center gap-3"
          aria-label="Restart the daemon"
          data-simple-mode-restart=""
        >
          <p className="m-0 min-w-0 flex-1 text-cell leading-base text-muted">
            Saved. It takes effect when the daemon restarts. Run <code>fy daemon restart</code> on this machine; ferrets
            keep running.
          </p>
        </section>
      )}
      <Dialog
        open={plan !== undefined}
        onClose={() => onPlanCancel?.()}
        title="Turn on simple mode?"
        width="32rem"
        footer={
          <>
            <Button type="button" className="min-h-[44px]" onClick={onPlanCancel}>
              Cancel
            </Button>
            <Button type="button" variant="primary" className="min-h-[44px]" disabled={busy} onClick={onPlanConfirm}>
              Turn on simple mode
            </Button>
          </>
        }
      >
        {plan === undefined ? null : (
          <div data-simple-mode-plan="" className="flex flex-col gap-3 text-cell leading-base">
            <section aria-label="Goes off">
              <p className="m-0 font-semibold text-fg">
                {plan.goesOff.length === 0
                  ? 'No running plugin goes off.'
                  : `${String(plan.goesOff.length)} running plugin${plan.goesOff.length === 1 ? '' : 's'} go off at the next restart:`}
              </p>
              <ul className="m-0 mt-1 flex flex-wrap gap-x-3 gap-y-1 p-0 text-muted" style={{ listStyle: 'none' }}>
                {plan.goesOff.map(plugin => (
                  <li key={plugin.id} data-goes-off={plugin.id}>
                    {plugin.title}
                  </li>
                ))}
              </ul>
            </section>
            <section aria-label="Stays on">
              <p className="m-0 font-semibold text-fg">These stay on:</p>
              <ul className="m-0 mt-1 flex flex-wrap gap-x-3 gap-y-1 p-0 text-muted" style={{ listStyle: 'none' }}>
                {plan.stays.map(plugin => (
                  <li key={plugin.id} data-stays={plugin.id}>
                    {plugin.title}
                  </li>
                ))}
              </ul>
            </section>
            <p className="m-0 text-muted">
              Other devices keep connecting. Turning it off again waits for your confirmation.
            </p>
          </div>
        )}
      </Dialog>
      {problem === undefined ? null : (
        <p role="alert" className="m-0 mt-2 text-meta font-semibold text-err">
          {problem}
        </p>
      )}
    </div>
  );
}

export function SimpleSettings({ client }: { readonly client: KernelClient }) {
  const [reading, setReading] = useState<Reading | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [plan, setPlan] = useState<SimpleModePlan | undefined>(undefined);
  const [restart, setRestart] = useState(false);

  const load = useCallback(async () => {
    try {
      setReading(await read(client));
    } catch (cause) {
      setProblem(reasonOf(cause));
    }
  }, [client]);
  useEffect(() => {
    void load();
  }, [load]);

  const write = useCallback(
    async (next: boolean) => {
      if (reading === undefined) return;
      setProblem(undefined);
      setBusy(true);
      try {
        const file = await readConfigFile(client, PLUGINS_FILE);
        const edit = switchedSimpleText(file.text, next ? 'on' : 'off');
        if (edit.kind === 'unreadable')
          setProblem('plugins.yaml cannot be read as it is; fix it in Settings › Files first.');
        else if (edit.kind === 'text') {
          const written = await writeConfigFile(client, PLUGINS_FILE, edit.text, file.etag);
          // ON is in effect once written, unless a change that is already waiting holds this save too (then the line
          // below says so, and no restart is offered); OFF waits for the owner, and the restart is offered once they allow it.
          if (next && written.outcome !== 'pending') setRestart(true);
        }
        await load();
      } catch (cause) {
        setProblem(reasonOf(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, load, reading],
  );

  /** ON shows what goes off first; OFF is held for the owner and needs no list. */
  const toggle = useCallback(
    async (next: boolean) => {
      if (!next) return write(false);
      setProblem(undefined);
      setBusy(true);
      try {
        setPlan(SimpleModePlanSchema.parse(await client.call('GET /v1/plugins/simple')));
      } catch (cause) {
        setProblem(reasonOf(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, write],
  );

  const planConfirm = useCallback(async () => {
    setPlan(undefined);
    await write(true);
  }, [write]);

  /** The machine lists the file's waiting change no more: the switch shows what is in effect now, and a changed value needs a restart. */
  const answered = useCallback(async () => {
    try {
      const next = await read(client);
      setReading(previous => {
        if (previous !== undefined && previous.on !== next.on) setRestart(true);
        return next;
      });
    } catch (cause) {
      setProblem(reasonOf(cause));
    }
  }, [client]);

  return (
    <SimpleSettingsView
      on={reading?.on ?? false}
      busy={busy || reading === undefined}
      onToggle={next => void toggle(next)}
      onPlanConfirm={() => void planConfirm()}
      onPlanCancel={() => setPlan(undefined)}
      {...(plan === undefined ? {} : { plan })}
      restart={restart}
      waits={<WaitsForYourOk daemon={daemonOfClient(client)} file={PLUGINS_FILE} onAnswered={() => void answered()} />}
      {...(problem === undefined ? {} : { problem })}
    />
  );
}
