/**
 * The runtime picker Ferrets' pages OFFER as slots (`ferrets.new-ferret-account`, `ferrets.move-account`), drawn by
 * Runtimes: one button per runtime that can run a ferret, with each login's health and, while Usage is on, the
 * runtime's quota. The page owns the draft and the model box; this panel only proposes a wrapper through the callbacks
 * Ferrets' contract declares, and reads nothing from the page but those props.
 *
 * A half is built per daemon, so the store made here belongs to one machine. Quota comes from Usage's contract
 * (`./lib/usage-feed.ts`); with Usage off the picker is drawn without it.
 */

import {
  type ChosenFerretAccount,
  type MoveAccountSlotProps,
  type NewFerretAccountSlotProps,
  isMoveAccountSlotProps,
  isNewFerretAccountSlotProps,
} from '@ferretry/core-ferrets/contract';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { type ChosenRuntime, RuntimeSelect } from '../components/runtime-select.tsx';
import { useLiveModelList, type LiveModelListState } from '../hooks/use-live-model-list.ts';
import { useUsageRows } from '../hooks/use-usage-rows.ts';
import {
  checkAccountPickerHealth,
  readAccountPickerCatalog,
  readAccountPickerHealth,
} from '../lib/account-picker-catalog.ts';
import { AccountPickerStore } from '../lib/account-picker-store.ts';
import type { LiveRuntimesClient } from '../lib/client.ts';
import { useNow } from '../ui.ts';

const noSubscribe = (): (() => void) => () => undefined;

const pickerStore = (client: LiveRuntimesClient): AccountPickerStore =>
  new AccountPickerStore({
    catalog: () => readAccountPickerCatalog(client),
    health: () => readAccountPickerHealth(client),
    checkHealth: () => checkAccountPickerHealth(client),
  });

/** What the page needs to know about the runtime picked: Ferrets' words, not this half's option record. */
export const chosenFerretAccount = (
  chosen: ChosenRuntime | null,
  live?: LiveModelListState,
): ChosenFerretAccount | null => {
  if (chosen === null) return null;
  const { account } = chosen;
  return {
    wrapper: account.wrapper,
    displayName: account.displayName,
    kind: account.kind,
    defaultModel: account.defaultModel,
    ...(account.requiresModel === true ? { requiresModel: true as const } : {}),
    ...(account.ownDefault === true ? { ownDefault: true as const } : {}),
    models: account.models.map(model => ({
      id: model.id,
      available: model.available,
      ...(model.label === undefined ? {} : { label: model.label }),
      ...(model.fast === undefined ? {} : { fast: model.fast }),
    })),
    ...(account.modelCatalog === undefined
      ? {}
      : {
          modelCatalog: {
            id: account.modelCatalog.id,
            label: account.modelCatalog.label,
            customIds: account.modelCatalog.customIds,
          },
        }),
    ...(live === undefined ? {} : { live }),
  };
};

/** Whether two proposals say the same thing: same content, and the same Refresh door (`run` is stable per login). */
const sameProposal = (a: ChosenFerretAccount | null, b: ChosenFerretAccount | null): boolean => {
  if (a === null || b === null) return a === b;
  const { live: liveA, ...restA } = a;
  const { live: liveB, ...restB } = b;
  if (JSON.stringify(restA) !== JSON.stringify(restB)) return false;
  if (liveA === undefined || liveB === undefined) return liveA === liveB;
  return (
    JSON.stringify(liveA.list) === JSON.stringify(liveB.list) &&
    liveA.refresh?.run === liveB.refresh?.run &&
    liveA.refresh?.busy === liveB.refresh?.busy
  );
};

interface FieldProps {
  readonly client: LiveRuntimesClient;
  readonly store: AccountPickerStore;
  readonly slot: NewFerretAccountSlotProps | MoveAccountSlotProps;
  /** The Move page's field. Said by the panel, never read from the props: New ferret names a harness too once a conversation is picked. */
  readonly moving: boolean;
}

function AccountField({ client, store, slot, moving }: FieldProps): ReactNode {
  const now = useNow();
  const { rows, at, error, settled: usageSettled } = useUsageRows(client);
  const move = moving && isMoveAccountSlotProps(slot) ? slot : null;
  const [ownRuntime] = useState(slot.value);
  const preferred = 'preferred' in slot ? slot.preferred : undefined;
  // RuntimeSelect proposes the choice from an effect keyed on this callback. A page keeps the proposal in state and draws the
  // slot again with fresh props, so a callback rebuilt on every render made the effect re-propose on every render: each
  // proposal (a new object) re-rendered the page, which rebuilt the callback ... React error #185 on the move screen. The
  // callback is therefore stable and reads the page's latest one from a ref.
  const proposed = useRef(slot.onChosen);
  proposed.current = slot.onChosen;
  // The live model list follows the runtime chosen: the page is told the choice again when the list arrives or changes.
  const [chosen, setChosen] = useState<ChosenRuntime | null>(null);
  const live = useLiveModelList(
    client,
    chosen?.account.modelCatalog === undefined || chosen.account.modelCatalog.discovery === true
      ? undefined
      : chosen.account.credentialId,
  );
  const onChosen = useCallback((next: ChosenRuntime | null) => setChosen(next), []);
  // Told only when what the page would learn differs from what it was last told: a proposal that is merely a new object
  // with the same content must not draw the page again, because the page keeps it in state.
  const lastTold = useRef<ChosenFerretAccount | null | undefined>(undefined);
  useEffect(() => {
    const next = chosenFerretAccount(chosen, live);
    if (lastTold.current !== undefined && sameProposal(lastTold.current, next)) return;
    lastTold.current = next;
    proposed.current(next);
  }, [chosen, live]);
  // Stable for the same reason; `onOffered` is optional, so what the page hands over is read at call time.
  const told = useRef(slot.onOffered);
  told.current = slot.onOffered;
  const onOffered = useCallback((wrappers: readonly string[] | null) => told.current?.(wrappers), []);
  const settled = useRef(slot.onSettled);
  settled.current = slot.onSettled;
  const onSettled = useCallback(() => settled.current?.(), []);
  const leftOut = chosen?.account.leftOut;
  return (
    <>
      <RuntimeSelect
        client={{ subscribe: client.subscribe ?? noSubscribe }}
        fallbackId={slot.fallbackId}
        labelId={slot.labelId}
        fallbackPlaceholder={slot.fallbackPlaceholder}
        noAccounts={slot.noAccounts as ReactNode}
        now={now}
        onChosen={onChosen}
        onOffered={onOffered}
        onSettled={onSettled}
        onValueChange={slot.onValueChange}
        store={store}
        usage={rows}
        usageAt={at}
        usageSettled={usageSettled}
        usageError={error}
        value={slot.value}
        tiles={!moving}
        {...(preferred === undefined ? {} : { preferred })}
        {...(move === null
          ? {}
          : {
              harness: move.harness,
              // The Move page starts on the ferret's own runtime, so the first value it hands over IS that runtime: the box offers it
              // last and opens on another login, and has no health check (the cards say what each login has left). A page that
              // starts on nothing keeps the check it always had.
              ...(ownRuntime === '' ? { offerHealthCheck: true } : { current: ownRuntime }),
            })}
        {...(move === null && slot.harness !== undefined ? { harness: slot.harness } : {})}
      />
      {leftOut === undefined ? null : (
        <p className="m-0 mt-2 break-words text-meta leading-base text-muted" data-account-left-out="">
          {leftOut}
        </p>
      )}
    </>
  );
}

const panelOf = (
  client: LiveRuntimesClient,
  accepts: (props: unknown) => props is NewFerretAccountSlotProps | MoveAccountSlotProps,
  moving: boolean,
): AppComponent<PanelProps> => {
  const store = pickerStore(client);
  return function AccountPanel(props: PanelProps) {
    // Keyed by the ferret the page is about: a second ferret on the same page starts again from ITS own login.
    return accepts(props) ? (
      <AccountField client={client} key={props.subject ?? ''} moving={moving} slot={props} store={store} />
    ) : null;
  };
};

/** The panel for the page that starts a ferret. */
export const createNewFerretAccountPanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  panelOf(client, isNewFerretAccountSlotProps, false);

/** The panel for the page that moves a ferret to another runtime of its harness. */
export const createMoveAccountPanel = (client: LiveRuntimesClient): AppComponent<PanelProps> =>
  panelOf(client, isMoveAccountSlotProps, true);
