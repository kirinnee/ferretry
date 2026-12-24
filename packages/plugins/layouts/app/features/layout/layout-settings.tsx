/**
 * THE `layout` SETTINGS PAGE (§5.3): ONE page, one set of rows — sidebar side, navigation, panels, density — and it is
 * DEVICE-FIRST (owner, 2026-12-11: "isn't the layout supposed to be device-based?"): a change is saved on THIS device, in the
 * app's saved data (`--device`): no route, nothing sent to a daemon, and a phone and a laptop can differ. The page is filed
 * with this device's look (Appearance), not under the machine.
 *
 * Saving for every device is a separate, explicit act: the "Use on all my devices" button writes this device's changes
 * through Layouts' own routes (`config/layout.yaml`, the same writes `fy layout set` makes), so every open app follows. The
 * machine's own Layout and Theme choosers and its saved layouts sit under that heading too. Outside a shell there is no
 * device, so the page is the machine's layout alone, as before. A device with no changes of its own follows the machine's.
 */
import type { DeviceLayout, NavCatalogItem } from '@ferretry/app';
import { Button, useRead } from '@ferretry/app';
import { Loading, SelectBox } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Apply } from './choice-row.tsx';
import { LayoutKeys } from './layout-keys.tsx';
import { LayoutGroup, LayoutRow } from './layout-row.tsx';
import { MiniShell } from './previews/mini-shell.tsx';
import { stateOfLayout } from './previews/scene.ts';
import { ThemePreview } from './previews/theme-preview.tsx';
import { SettingPreview } from '@ferretry/app';
import { changesFromOverrides, LAYOUT_ID, presetLabel, refusalSentence } from '../../lib/layout-model.ts';
import type { LayoutsConnection } from '../../lib/layouts-connection.ts';
import { navSources } from '../../lib/list-places.ts';

const INPUT_CLASS =
  'kt-input min-h-[44px] w-full min-w-0 rounded-control border border-border bg-surface-2 px-2 text-fg';

function Choose({
  label,
  value,
  ids,
  busy,
  onChoose,
}: {
  readonly label: string;
  readonly value: string;
  readonly ids: readonly { readonly id: string; readonly origin: 'built-in' | 'saved' }[];
  readonly busy: boolean;
  readonly onChoose: (id: string) => void;
}) {
  return (
    <SelectBox
      className="max-w-[16rem]"
      disabled={busy}
      label={label}
      onChange={onChoose}
      options={ids.map(item => ({ value: item.id, label: presetLabel(item.id, item.origin) }))}
      value={value}
    />
  );
}

/** The words a chooser shows for the preset `id`: its label in the list, else the id itself. */
function nameOf(items: readonly { readonly id: string; readonly origin: 'built-in' | 'saved' }[], id: string): string {
  const item = items.find(entry => entry.id === id);
  return item === undefined ? id : presetLabel(item.id, item.origin);
}

function Problem({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="m-0 text-ui text-err">
      {children}
    </p>
  );
}

export interface LayoutSettingsProps {
  readonly connection: LayoutsConnection;
  /** This device's own choice; absent outside the shell, where the page offers only the shared layout. */
  readonly device?: DeviceLayout;
  /** The installed navigation places (the shell's `useNavCatalog()`); absent outside the shell. */
  readonly navCatalog?: readonly NavCatalogItem[];
  /** The ferret side panels no paired machine offers (the shell's `useAbsentPanels`): left out of the controls. */
  readonly absentPanels?: ReadonlySet<string>;
  /** The machine is away (the page's own line says so): no loader turns while nothing has been read yet. */
  readonly away?: boolean;
  /** Goes up on each step from away to back: what was read stays, and is read again behind it. */
  readonly backSignal?: number;
}

export function LayoutSettings({
  connection,
  device,
  navCatalog,
  absentPanels,
  away = false,
  backSignal = 0,
}: LayoutSettingsProps) {
  const { api, onChanged } = connection;
  // What the daemon holds, read on mount and again after every `layouts.changed` (the CLI, another device, this tab's own save).
  const {
    value: read,
    error: unread,
    refresh,
  } = useRead(async call => ({ current: await api.current(call), list: await api.list(call) }), [api]);
  const seenBack = useRef(backSignal);
  useEffect(() => {
    if (backSignal === seenBack.current) return;
    seenBack.current = backSignal;
    void refresh();
  }, [backSignal, refresh]);
  useEffect(() => onChanged(() => void refresh()), [onChanged, refresh]);
  // Which write is running (a key), so only the button pressed shows the spinner while every control stays off.
  const [working, setWorking] = useState<string | null>(null);
  const busy = working !== null;
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [saveAs, setSaveAs] = useState('');
  const ids = useId();
  const changes = device === undefined ? 0 : Object.keys(device.overrides).length;

  /** Runs one write on the daemon, then reads again; the refusal becomes the sentence the page shows (and goes back to the row that asked, which useAction would not hand back). */
  const run = useCallback(
    async (write: () => Promise<unknown>, key = 'write'): Promise<string | undefined> => {
      setWorking(key);
      setNotice(undefined);
      try {
        await write();
        void refresh();
        return undefined;
      } catch (error) {
        const sentence = refusalSentence(error);
        setNotice(sentence);
        return sentence;
      } finally {
        setWorking(null);
      }
    },
    [refresh],
  );

  // A read that fails after one that worked keeps what is on screen: the layout did not stop existing.
  if (read === undefined)
    return unread === undefined ? (
      away ? null : (
        <Loading kind="page" label="Reading the layout…" />
      )
    ) : (
      <Problem>{unread instanceof Error ? unread.message : 'The layout could not be read.'}</Problem>
    );

  const { current, list } = read;
  const saved = list.layouts.filter(layout => layout.origin === 'saved');
  const catalog = navCatalog === undefined ? undefined : navSources(navCatalog);
  const owner: Apply = changesToSave => run(() => api.set({ body: { changes: [...changesToSave] } }));
  const theirs: Apply = async changesToSave => {
    for (const change of changesToSave) {
      const refused = device?.set(change.path, change.value);
      if (refused !== undefined) return refused;
    }
    return undefined;
  };

  /** The machine's own Layout and Theme choosers: what every device follows that has nothing of its own. */
  const machineChoosers = (
    <>
      <LayoutRow
        id={`${ids}-layout`}
        name="Layout"
        hint={`${nameOf(list.layouts, current.layout.id)} — the layout in use, with your changes applied`}
        preview={
          <SettingPreview
            className="fy-ls"
            label={`Layout: ${nameOf(list.layouts, current.layout.id)}`}
            value={current.layout.id}
            after={<MiniShell state={stateOfLayout(current.layout)} />}
          />
        }
        control={() => (
          <Choose
            label="Layout"
            value={list.current.layout}
            ids={list.layouts}
            busy={busy}
            onChoose={id => void run(() => api.choose({ body: { layout: id } }))}
          />
        )}
      />
      <LayoutRow
        id={`${ids}-theme`}
        name="Theme"
        hint={`${current.theme.label} — colours, type and spacing`}
        preview={<ThemePreview theme={current.theme} />}
        control={() => (
          <Choose
            label="Theme"
            value={list.current.theme}
            ids={list.themes}
            busy={busy}
            onChoose={id => void run(() => api.chooseTheme({ body: { theme: id } }))}
          />
        )}
      />
    </>
  );

  /** The saved layouts: start over (this device's own on the device page, the machine's outside the shell), save the one in use under a name, remove one. Every device can switch to them. */
  const savedLayouts = (
    <LayoutGroup label="Saved layouts">
      <LayoutRow
        id={`${ids}-reset`}
        name="Start over"
        hint={
          device === undefined
            ? 'Drop your changes and use the built-in default'
            : 'Drop what this device changed and follow the shared layout again; other devices are not touched'
        }
        control={() =>
          confirmingReset ? (
            <span className="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="danger"
                busy={working === 'reset'}
                busyLabel="Resetting…"
                disabled={busy}
                onClick={() => {
                  // On the device page "start over" is this device's own: the machine's layout, and every other device, stay as they are.
                  if (device === undefined) {
                    // The question stays up while the machine answers, so the spinner shows where it was pressed.
                    void run(() => api.reset(), 'reset').then(() => setConfirmingReset(false));
                  } else {
                    setConfirmingReset(false);
                    device.reset();
                  }
                }}
              >
                Confirm reset
              </Button>
              <Button type="button" size="sm" onClick={() => setConfirmingReset(false)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={busy || (device !== undefined && changes === 0)}
              onClick={() => setConfirmingReset(true)}
            >
              Reset
            </Button>
          )
        }
      />
      <LayoutRow
        id={`${ids}-save`}
        name="Save as a new layout"
        hint="Keep the layout in use under a name, to switch back to or share"
        control={labelId => (
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <input
              type="text"
              aria-labelledby={labelId}
              className={`${INPUT_CLASS} max-w-[14rem]`}
              value={saveAs}
              placeholder="mine"
              disabled={busy}
              onChange={event => setSaveAs(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              busy={working === 'save'}
              busyLabel="Saving…"
              disabled={busy || !LAYOUT_ID.test(saveAs)}
              onClick={() => {
                void run(() => api.save({ body: { id: saveAs } }), 'save').then(refusal => {
                  if (refusal === undefined) setSaveAs('');
                });
              }}
            >
              Save layout
            </Button>
          </span>
        )}
      />
      {saved.map(layout => (
        <LayoutRow
          key={layout.id}
          id={`${ids}-${layout.id}`}
          name={layout.id}
          hint="A saved layout"
          control={() => (
            <Button
              type="button"
              size="sm"
              aria-label={`Remove ${layout.id}`}
              busy={working === `remove:${layout.id}`}
              busyLabel="Removing…"
              disabled={busy}
              onClick={() => void run(() => api.remove({ params: { layoutId: layout.id } }), `remove:${layout.id}`)}
            >
              Remove
            </Button>
          )}
        />
      ))}
    </LayoutGroup>
  );

  // Outside a shell there is no device: the machine's layout is the only one, as it always was.
  if (device === undefined) {
    return (
      <div className="fy-lr-page" data-layout-settings="">
        {notice === undefined ? null : <Problem>{notice}</Problem>}
        <LayoutGroup label="In use">{machineChoosers}</LayoutGroup>
        <LayoutKeys layout={current.layout} apply={owner} busy={busy} catalog={catalog} absentPanels={absentPanels} />
        {savedLayouts}
      </div>
    );
  }

  return (
    <div className="fy-lr-page" data-layout-settings="">
      {notice === undefined ? null : <Problem>{notice}</Problem>}

      {/* Device first: this is where a change is saved unless the person says otherwise, said once, in a line. */}
      <p className="fy-lr-caption" data-layout-scope="device" data-layout-caption="">
        {changes === 0
          ? 'Saved on this device only. It follows the shared layout until you change a row.'
          : `Saved on this device only. ${changes} ${changes === 1 ? 'change is' : 'changes are'} yours here; other devices are not touched.`}
      </p>

      {device.refused === undefined ? null : (
        <LayoutGroup label="In use">
          <LayoutRow
            id={`${ids}-refused`}
            name="Refused layout"
            hint={`The layout "${device.refused.layout}" cannot be used here: ${device.refused.issues[0]?.message ?? 'a name it holds is not installed'}.`}
            control={() => null}
          />
        </LayoutGroup>
      )}

      <LayoutKeys layout={device.inForce} apply={theirs} busy={false} catalog={catalog} absentPanels={absentPanels} />

      <LayoutGroup label="This device">
        <LayoutRow
          id={`${ids}-follow`}
          name="Follow the shared layout"
          hint={changes === 0 ? 'This device has no changes of its own' : 'Drop what this device changed'}
          control={() => (
            <Button type="button" size="sm" disabled={changes === 0} onClick={() => device.reset()}>
              Follow again
            </Button>
          )}
        />
      </LayoutGroup>

      <LayoutGroup label="All my devices">
        <LayoutRow
          id={`${ids}-share`}
          name="Use on all my devices"
          hint={
            changes === 0
              ? 'Nothing to share yet: this device has no changes of its own'
              : 'Save this device’s changes on this computer, so every device without its own follows them'
          }
          control={() => (
            <Button
              type="button"
              size="sm"
              busy={working === 'share'}
              busyLabel="Saving…"
              disabled={busy || changes === 0}
              onClick={() => void run(() => shareWith(api, device.overrides), 'share')}
            >
              Use on all my devices
            </Button>
          )}
        />
        {machineChoosers}
      </LayoutGroup>

      {savedLayouts}
    </div>
  );
}

/** Saves this device's own changes as the machine's, in batches the route accepts (20 keys at most). */
async function shareWith(api: LayoutsConnection['api'], overrides: DeviceLayout['overrides']): Promise<void> {
  const changes = changesFromOverrides(overrides);
  for (let start = 0; start < changes.length; start += 20)
    await api.set({ body: { changes: changes.slice(start, start + 20) } });
}
