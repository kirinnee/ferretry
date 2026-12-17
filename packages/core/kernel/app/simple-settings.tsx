/**
 * SETTINGS › GENERAL › SIMPLE MODE: one switch that turns every plugin off but the core and the chat set (just a chat,
 * nothing else). It edits the one `simple:` key of `config/plugins.yaml` through the ordinary configuration-file routes
 * (the same door `fy daemon simple` uses): turning it ON tightens and is written at once; turning it OFF loosens, so
 * the daemon holds it until the owner confirms it, which this tab offers. The daemon picks its plugins at boot, so the
 * row says a restart makes it real. The pure rules (`simpleModeOf`, `switchedSimpleText`) are the contract's, not this
 * file's.
 */
import { SettingGroup, SettingRow, SettingSwitch } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import { simpleModeOf, switchedSimpleText } from '../contract/plugin-switch.ts';
import { confirmHeld, readConfigFile, readConfigStatus, reasonOf, writeConfigFile } from './config-files/api.ts';
import type { KernelClient } from './lib/client.ts';

const PLUGINS_FILE = 'plugins.yaml';

interface Reading {
  /** What the file says now (in effect). */
  readonly on: boolean;
  readonly etag: string;
  /** An edit held for the owner, when there is one. */
  readonly held?: { readonly etag: string; readonly changes: readonly string[] };
}

async function read(client: KernelClient): Promise<Reading> {
  const [file, status] = await Promise.all([readConfigFile(client, PLUGINS_FILE), readConfigStatus(client)]);
  const held = status.pending.find(pending => pending.path === PLUGINS_FILE);
  return {
    on: simpleModeOf(file.text) === true,
    etag: file.etag,
    ...(held === undefined ? {} : { held: { etag: held.etag, changes: held.changes } }),
  };
}

/** The tab, drawn from plain values so every state can be rendered without a daemon. */
export function SimpleSettingsView({
  on,
  busy,
  problem,
  held,
  onToggle,
  onConfirm,
}: {
  readonly on: boolean;
  readonly busy: boolean;
  readonly problem?: string;
  readonly held?: readonly string[];
  readonly onToggle: (next: boolean) => void;
  readonly onConfirm: () => void;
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
      {held === undefined ? null : (
        <section
          className="kt-panel kt-panel--flat py-panel flex flex-wrap items-center gap-3"
          aria-label="Waiting for your confirmation"
          data-simple-mode-held=""
        >
          <p className="m-0 min-w-0 flex-1 text-cell leading-base text-muted">
            Waiting for you: {held.join('; ')}. It starts applying at the next daemon restart once you confirm.
          </p>
          <Button type="button" className="min-h-[44px]" disabled={busy} onClick={onConfirm}>
            Confirm
          </Button>
        </section>
      )}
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

  const toggle = useCallback(
    async (next: boolean) => {
      if (reading === undefined) return;
      setProblem(undefined);
      setBusy(true);
      try {
        const file = await readConfigFile(client, PLUGINS_FILE);
        const edit = switchedSimpleText(file.text, next ? 'on' : 'off');
        if (edit.kind === 'unreadable')
          setProblem('plugins.yaml cannot be read as it is; fix it in Settings › Files first.');
        else if (edit.kind === 'text') await writeConfigFile(client, PLUGINS_FILE, edit.text, file.etag);
        await load();
      } catch (cause) {
        setProblem(reasonOf(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, load, reading],
  );

  const confirm = useCallback(async () => {
    const held = reading?.held;
    if (held === undefined) return;
    setBusy(true);
    const failed = await confirmHeld(client, { path: PLUGINS_FILE, etag: held.etag });
    if (failed !== null) setProblem(failed);
    await load();
    setBusy(false);
  }, [client, load, reading]);

  return (
    <SimpleSettingsView
      on={reading?.on ?? false}
      busy={busy || reading === undefined}
      onToggle={next => void toggle(next)}
      onConfirm={() => void confirm()}
      {...(reading?.held === undefined ? {} : { held: reading.held.changes })}
      {...(problem === undefined ? {} : { problem })}
    />
  );
}
