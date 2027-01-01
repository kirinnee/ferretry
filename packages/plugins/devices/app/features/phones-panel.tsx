/**
 * THE PHONES PANEL beside a ferret (`ferret.side`): the phones the linked workers list, and one tab per phone that is open.
 *
 * It composes what the half owns: the list (`usePhones`), the shell's instance tabs (`useWorkspaceInstanceList`: an open phone
 * is a tab, its ✕ closes the phone on the daemon), and one `PhoneScreen` for the phone on show. Without the `device` grant
 * or the unlock the daemon refuses the list, and the panel says that in a sentence rather than showing nothing.
 *
 * The shell keeps every panel mounted, so this one stays mounted for its tabs' registration, but a phone's PICTURE STREAM is
 * attached only while this panel is the one on show: switching to Chat or another panel closes it, and coming back opens it
 * again (a hidden panel must not hold one of a phone's few viewer places). The list wins over a screen while "All phones" is
 * open, and Open / Show also select the phone's tab in the shell, so the tab row and the screen never disagree.
 */
import { useWorkspaceInstanceList, useWorkspaceInstances } from '@ferretry/app';
import { Badge, Button } from '@ferretry/app/ui';
import type { PanelIntent, PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PhoneView } from '../../contract/index.ts';
import { usePhones } from '../hooks/use-phones.ts';
import { KIND_WORDS, PHONES_PANEL as PANEL, phoneTab as keyOf } from '../lib/phone-model.ts';
import { PhoneScreen } from './phone-screen.tsx';

const none = (): string => '';
const noListen = (): (() => void) => () => undefined;

export function PhonesPanel({
  client,
  pollMs,
  intent,
}: {
  readonly client: PluginClient;
  readonly pollMs?: number;
  /** What the host just asked of this panel: "show-phone" shows the phone a pressed `%phone:` named, and opens it first when it is not open. */
  readonly intent?: PanelIntent;
}) {
  const store = useWorkspaceInstances();
  const active = useSyncExternalStore(store?.subscribe ?? noListen, store?.active ?? none);
  // Outside a shell there is no other panel to hide behind, so the screen is always on show.
  const onShow = store === null || active === PANEL || active.startsWith(`${PANEL}:`);
  const phones = usePhones(client, onShow, pollMs);
  const [shown, setShown] = useState<string>();
  const [listing, setListing] = useState(false);
  const all = phones.phones ?? [];
  const open = all.filter(phone => phone.open);
  // The list wins: while it is open there is no screen, whichever phone was shown last.
  const current = listing ? undefined : (open.find(phone => keyOf(phone) === shown) ?? open[0]);

  useWorkspaceInstanceList(
    PANEL,
    open.map(phone => ({ id: keyOf(phone), label: phone.name })),
    {
      select: id => {
        setShown(id);
        setListing(false);
      },
      // The tab's ✕ closes the phone on the daemon; a refused close returns false, so the tab stays.
      close: async id => {
        const phone = open.find(candidate => keyOf(candidate) === id);
        return phone === undefined ? undefined : await phones.close(phone);
      },
    },
    phones.phones !== undefined,
  );

  const show = async (phone: PhoneView): Promise<void> => {
    if (phone.open || (await phones.open(phone))) {
      setShown(keyOf(phone));
      setListing(false);
      store?.select(`${PANEL}:${keyOf(phone)}`);
    }
  };

  // A request waits for the next list (the panel may mount with it) and is over then, with the phone or without it: neither a phone that comes
  // back an hour later nor a panel drawn anew opens one nobody asks for now.
  const answered = useRef(0);
  const waiting = useRef<{ readonly id: number; readonly list: readonly PhoneView[] | undefined }>(undefined);
  const asked = intent?.action === 'show-phone' ? all.find(phone => keyOf(phone) === intent.target) : undefined;
  const latest = useRef(show);
  latest.current = show;
  useEffect(() => {
    if (intent?.action !== 'show-phone' || intent.id <= answered.current) return;
    if (asked === undefined) {
      if (waiting.current?.id !== intent.id) waiting.current = { id: intent.id, list: phones.phones };
      if (waiting.current.list === phones.phones) return;
    }
    answered.current = intent.id;
    if (store !== null && !store.claimIntent('show-phone', intent.id)) return;
    if (asked !== undefined) void latest.current(asked);
  }, [intent, asked, store, phones.phones]);

  if (phones.phones === undefined) {
    return (
      <p role="status" className="m-0 p-panel text-cell text-muted" data-phones-state="loading">
        {phones.problem ?? 'Looking for phones…'}
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-phones-panel="">
      {phones.problem === null ? null : (
        <p role="alert" className="m-0 px-panel py-2 text-cell text-err" data-phones-problem="">
          {phones.problem}
        </p>
      )}
      {current === undefined ? (
        <PhoneList phones={all} onShow={phone => void show(phone)} />
      ) : onShow ? (
        <PhoneScreen
          key={keyOf(current)}
          client={client}
          phone={current}
          onTakeOver={() => void phones.setHolder(current, 'take-over')}
          onHandBack={() => void phones.setHolder(current, 'hand-back')}
          onList={() => setListing(true)}
        />
      ) : null}
    </div>
  );
}

function PhoneList({
  phones,
  onShow,
}: {
  readonly phones: readonly PhoneView[];
  readonly onShow: (phone: PhoneView) => void;
}) {
  if (phones.length === 0) {
    return (
      <div className="flex flex-col gap-1 p-panel" data-phones-state="empty">
        <p className="m-0 text-body font-medium">No phones yet</p>
        <p className="m-0 text-cell text-muted">
          A phone is listed only while it is running. On the worker machine, start an Android emulator, or plug in an
          Android phone and allow USB debugging. If the worker found no emulator and no phone when it connected, it
          offers none: set one up, then start the worker (fyw run) again on that machine. Starting one from this app is
          not built yet. iPhone and iPad simulators are not shown yet.
        </p>
      </div>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-panel" aria-label="Phones" data-phones-list="">
      {phones.map(phone => (
        <li key={keyOf(phone)} className="flex items-center gap-2 rounded-panel border border-line p-panel">
          <div className="min-w-0 flex-1">
            <p className="m-0 truncate text-body font-medium">{phone.name}</p>
            <p className="m-0 truncate text-meta text-muted">
              {phone.workerName} · {KIND_WORDS[phone.kind]} · {phone.width}×{phone.height}
            </p>
          </div>
          {phone.open ? <Badge tone="ok">Open</Badge> : null}
          <Button type="button" variant={phone.open ? 'secondary' : 'primary'} onClick={() => onShow(phone)}>
            {phone.open ? 'Show' : 'Open'}
          </Button>
        </li>
      ))}
    </ul>
  );
}
