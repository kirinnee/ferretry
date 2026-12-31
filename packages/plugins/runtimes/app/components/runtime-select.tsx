/**
 * THE NEW-SESSION RUNTIME CHOICE: the app's SelectBox, the runtimes grouped under Claude and Codex.
 *
 * The owner asked for one custom list control everywhere ("for dropdown, please use a custom component … on mobile, make it appear in
 * the middle as a modal … like a combo box, where people can type to search"), and New ferret is now the only start form, so
 * its runtime field is that control: a closed box showing the chosen runtime, a drawn list (a search field once it is long, a
 * centred dialog on a phone) with each runtime under its harness, and the machine's first usable runtime already chosen.
 *
 * ONE ANSWER ACROSS BOTH GROUPS. The box holds one value, the runtime's wrapper, across Claude and Codex; the groups only head
 * the list. A runtime that cannot run a session (its login is gone) is listed greyed with the reason, never pickable.
 *
 * THE DRAFT STAYS THE SOURCE OF TRUTH. A pick writes the runtime's wrapper into the draft, exactly as typing it would, and what
 * the box shows is read back from that text — so a value this page did not choose (a stale one after a daemon switch) can never
 * show one runtime and send another. When nothing offered matches the text, the first usable runtime (or the one a Launch
 * button named) replaces it. A runtime the roster never mentioned can still be typed, but only where the roster could not be
 * read at all — the one place there is nothing to pick.
 *
 * EVERY MISSING FACT STAYS MISSING. A runtime's row shows quota only when the cached feed has a row for it and health only when
 * the login's status was read; an unread fact draws nothing rather than "quota —" or "never checked". The chosen runtime's
 * quota and health are also drawn under the box, in their tones, so they are seen without opening the list.
 *
 * TWO WAYS TO DRAW ONE CHOICE. `tiles` (New ferret) puts every runtime on the page as a radio group instead of a closed box
 * (`runtime-tiles.tsx`); the roster, the draft and what the page is told are the same code either way.
 */

import { inToolOrder } from '@ferretry/plugin-logins/contract';
import { daemonSettingsHref, viewerClock, viewerTime } from '@ferretry/app';
import { Loading, SelectBox, type SelectOption } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { Activity } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAccountPickerSlice } from '../hooks/use-account-picker.ts';
import { accountHealthView } from '../lib/account-health-view.ts';
import type { PickerAccount } from '../lib/account-picker-catalog.ts';
import type { AccountPickerStore } from '../lib/account-picker-store.ts';
import { bestOtherLogin, emptyBoxLine, leftLine, moveListOrder, moveRowHint } from '../lib/move-choices.ts';
import { quotaParts } from '../lib/quota-text.ts';
import {
  blockedReason,
  needsSetup,
  noneCanStartButton,
  noneCanStartWords,
  readingIsOld,
  tileOrder,
} from '../lib/runtime-tile-model.ts';
import { currentDaemon, followInApp, goInApp } from '../features/fleet/shell/machine-route.ts';
import { supportedHarnessKeys } from '../../contract/harness-words.ts';
import { modelDisplayName } from '../../contract/index.ts';
import { Button, cn } from '../ui.ts';
import { RuntimeTiles } from './runtime-tiles.tsx';
import {
  type AccountPickerOption,
  accountPickerOptions,
  firstUsableAccountOption,
  fleetHarnessLabel,
  hintedAccountOption,
  sameHarnessAccountOptions,
} from '../lib/daemon-picker-model.ts';

/** The harnesses a runtime can drive, in the order their groups are drawn; a harness it has no behaviour for follows, unusable. */
const harnessOrder = (options: readonly AccountPickerOption[]): readonly PickerAccount['kind'][] =>
  // The one tool order (Logins' tool-order.ts); a harness it does not name follows, in the order it arrived.
  inToolOrder([...new Set([...supportedHarnessKeys(), ...options.map(option => option.kind)])], kind => kind);

const HEALTH_TONE = {
  ok: 'text-ok',
  bad: 'text-err',
  warn: 'text-warn',
  muted: 'text-faint',
} as const;

const QUOTA_TONE = { muted: 'text-faint', warn: 'text-warn', err: 'text-err' } as const;

/** A runtime the form chose. The client the store reads through belongs to one daemon, so it names no pairing. */
export interface ChosenRuntime {
  readonly account: AccountPickerOption;
}

export interface RuntimeSelectProps {
  /** The roster of the one daemon whose runtimes this may ever offer (the store is made over its client). */
  readonly store: AccountPickerStore;
  /** The client bound to that daemon: the roster is read again when its runtimes move. */
  readonly client: Pick<PluginClient, 'subscribe'>;
  /** The instant the quota readouts are judged against, in epoch milliseconds: the shell's clock, never this file's. */
  readonly now: number;
  /** Usage's quota rows for this daemon, joined by the login each runtime uses (empty when Usage is off). */
  readonly usage: readonly UsageAccountView[];
  /** When those rows were collected (epoch ms); `null` when unknown, stale or unread. Tiles are blocked by them only while fresh. */
  readonly usageAt?: number | null;
  /**
   * Whether the first usage read has finished (answered, failed or Usage is off). Tiles hold their order, the first fill and the
   * page's `onSettled` until it has: a tile is drawn once, in its place, and a reading that arrives later must not move it.
   */
  readonly usageSettled?: boolean;
  /** Why the cached quota feed is missing, if it is. Never fails the roster. */
  readonly usageError: string | null;
  /** The typed draft: the wrapper a session would start on. */
  readonly value: string;
  readonly onValueChange: (next: string) => void;
  /** Told which offered runtime the draft names now (or `null`), so the model box can follow it. */
  readonly onChosen: (chosen: ChosenRuntime | null) => void;
  /** Told the wrappers that can run a session now (`null` until the roster is read), whenever they change. */
  readonly onOffered?: (wrappers: readonly string[] | null) => void;
  /** Told once the roster's first read has finished, answered or failed (never while it is still on its way). */
  readonly onSettled?: () => void;
  /** Drawn INSTEAD of the buttons when the roster was read and nothing can run a session. */
  readonly noAccounts: ReactNode;
  /** A Launch button's runtime, used only when offered and usable. */
  readonly preferred?: string;
  /** Narrow the offer to one harness (a move stays within its harness). */
  readonly harness?: PickerAccount['kind'];
  /**
   * The Move page: the runtime the ferret is on now. It is drawn last and marked "now", the list says what is left of each login in
   * the words of the cards, and the box opens on ANOTHER login (see `bestOtherLogin`) until the person chooses one.
   */
  readonly current?: string;
  /** Offer "Check now", the one place the host is asked to check each login again. Never done on mount. */
  readonly offerHealthCheck?: boolean;
  /** The id the box (or the typed fallback input) takes, so the page's own label keeps pointing at it. */
  readonly fallbackId: string;
  /** The page's visible label element: the box announces (and titles its dialog with) that text, not a generic word. */
  readonly labelId?: string;
  readonly fallbackPlaceholder: string;
  /** Draw every runtime at once as tiles, one that is out of quota or signed out greyed too, instead of a closed box. */
  readonly tiles?: boolean;
}

const DAY_MS = 86_400_000;
/** When a limit lifts, on the reader's own clock: the time alone within a day, else with its date. */
const liftTime = (at: number, now: number): string => (at - now < DAY_MS ? viewerClock(at) : viewerTime(at));

/** The harness groups that have something to show, in a fixed order. A harness with none is not drawn. */
const harnessGroups = (options: readonly AccountPickerOption[]) =>
  harnessOrder(options)
    .map(kind => ({
      kind,
      label: options.find(option => option.kind === kind)?.harnessDisplayName ?? fleetHarnessLabel(kind),
      options: options.filter(option => option.kind === kind),
    }))
    .filter(group => group.options.length > 0);

/**
 * A runtime's closed select lets its value wrap (a second line) instead of cutting it with an ellipsis: two runtimes of one
 * kind differ only at the END of their words (`Claude (sam@example.com)`), and a cut there
 * would hide the one part that tells them apart.
 */
export const WRAPPING_SELECT =
  '!h-auto min-h-control py-1.5 [&>span:first-child]:whitespace-normal [&>span:first-child]:break-words [&>span:first-child]:text-clip';

/** What a runtime runs on, in the words a person picks by: its login's catalog, then its default model. The stored name is not one of them: the row's name already tells runtimes apart. */
const runtimeHint = (account: AccountPickerOption): string => {
  const hint = [
    account.modelCatalog?.label,
    account.defaultModel === null ? null : modelDisplayName(account.defaultModel, account.models),
  ].filter(part => part != null);
  return hint.length === 0 ? 'default model' : hint.join(' · ');
};

/** One runtime as a list row: its name, then the words a person picks by (what it runs on, its quota, its health, why it is off). */
const optionOf = (account: AccountPickerOption, now: number): SelectOption => {
  const health = account.health === null ? null : accountHealthView(account.health, now, account.credentialStore);
  const parts = [
    runtimeHint(account),
    ...quotaParts(account.quota, now).map(part => part.text),
    ...(health === null ? [] : [health.label.toLowerCase()]),
    ...(account.unavailableReason === null ? [] : [account.unavailableReason]),
  ];
  return {
    value: account.wrapper,
    label: `${account.displayName} (${account.toolName})`,
    hint: parts.join(' · '),
    disabled: !account.available,
  };
};

/**
 * Why a runtime is greyed, in ONE plain line with the way to fix it. The runtimes that cannot start are not choices; the
 * first one's own reason is said (the daemon's: the same fact a start is judged by) and the rest are counted.
 */
function BlockedNote({ blocked }: { readonly blocked: readonly AccountPickerOption[] }): ReactNode {
  const first = blocked[0];
  if (first === undefined) return null;
  const daemon = currentDaemon();
  const more = blocked.length - 1;
  return (
    <p className="m-0 text-meta leading-base text-muted" data-runtime-blocked="">
      {first.displayName}: {first.unavailableReason ?? 'it cannot start'}
      {more > 0 ? ` (and ${more} more)` : ''}.{' '}
      {daemon === null ? null : (
        <a className="underline" href={daemonSettingsHref(daemon, 'runtimes', 'runtimes')} onClick={followInApp}>
          Fix it in Settings
        </a>
      )}
    </p>
  );
}

/** What the chosen runtime's login and quota say, in their tones, under the box. Draws nothing when neither fact is known. */
function ChosenReadout({ account, now }: { readonly account: AccountPickerOption; readonly now: number }): ReactNode {
  const health = account.health === null ? null : accountHealthView(account.health, now, account.credentialStore);
  const quota = quotaParts(account.quota, now);
  if (quota.length === 0 && health === null) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 text-2xs" data-runtime-chosen="">
      {quota.map(part => (
        <span
          className={cn('mono shrink-0', QUOTA_TONE[part.tone])}
          data-runtime-quota=""
          key={part.text}
          {...(part.title === undefined ? {} : { title: part.title })}
        >
          {part.text}
        </span>
      ))}
      {health === null ? null : (
        <span className={cn('mono', HEALTH_TONE[health.tone])} title={health.detail}>
          {health.label.toLowerCase()}
        </span>
      )}
    </span>
  );
}

/**
 * The runtime field for a surface that STARTS a session.
 *
 * It subscribes to the roster once and projects everything from that: the manifest, the cached quota
 * rows handed in and the stored health the store hydrates beside it. It reads nothing else and writes
 * only the draft — choosing a button probes no runtime and starts nothing.
 */
/** The first tile that can be chosen, in the order the tiles are drawn. */
const firstDrawn = (
  offered: readonly AccountPickerOption[],
  held: readonly string[],
  now: number,
  unread: (option: AccountPickerOption) => boolean,
): AccountPickerOption | null => {
  const drawn = tileOrder(offered, option => option.available, held, now, unread);
  return firstUsableAccountOption(drawn.flatMap(wrapper => offered.filter(candidate => candidate.wrapper === wrapper)));
};

/** The words the page's own label shows (New ferret: "Runtime"; Move: "Agent wrapper"), so the box says what the person reads. */
function useVisibleLabel(labelId: string | undefined): string {
  const [text, setText] = useState('Runtime');
  useLayoutEffect(() => {
    const shown = labelId === undefined ? '' : (document.getElementById(labelId)?.textContent ?? '').trim();
    setText(shown === '' ? 'Runtime' : shown);
  }, [labelId]);
  return text;
}

export function RuntimeSelect({
  store,
  client,
  now,
  usage,
  usageAt = null,
  usageSettled = true,
  usageError,
  value,
  onValueChange,
  onChosen,
  onOffered,
  onSettled,
  noAccounts,
  preferred,
  harness,
  current,
  offerHealthCheck = false,
  fallbackId,
  labelId,
  fallbackPlaceholder,
  tiles = false,
}: RuntimeSelectProps): ReactNode {
  const label = useVisibleLabel(labelId);
  const slice = useAccountPickerSlice(store, client);
  const published = slice.catalog?.accounts ?? null;
  const health = slice.health;
  // Every runtime can run a ferret: the mode (auto | interactive) is chosen per launch, never built into a runtime.
  const rostered = useMemo(() => {
    // One nobody chose is not offered, unless a link or the draft names it: then somebody did.
    const all =
      accountPickerOptions(published, usage, health)?.filter(
        option => option.unasked !== true || option.wrapper === value || option.wrapper === preferred,
      ) ?? null;
    return harness === undefined ? all : sameHarnessAccountOptions(all, harness);
  }, [published, usage, health, harness, value, preferred]);
  // Tiles also refuse a runtime whose login is spent or signed out. Held as one string, so the clock's tick changes the
  // offer only when a reason does.
  const held = JSON.stringify(
    tiles && rostered !== null
      ? rostered.map(option => blockedReason(option, now, at => liftTime(at, now), usageAt))
      : [],
  );
  const offered = useMemo(() => {
    if (!tiles || rostered === null) return rostered;
    const reasons = JSON.parse(held) as readonly (string | null)[];
    return rostered.map((option, index) => {
      const reason = reasons[index] ?? null;
      return { ...option, available: reason === null, unavailableReason: reason };
    });
  }, [tiles, rostered, held]);
  const order = useRef<readonly string[]>([]);
  const shown = useRef(new Set<string>());
  // A move chooses by what is left, so it waits for the first reading as tiles do: a number that arrives later must never move the choice.
  const ready = (!tiles && current === undefined) || usageSettled;
  const moving = current !== undefined;
  /** The Move page opens on another login ONCE; after that, and after any choice of the person's, the box is theirs. */
  const opened = useRef<string | null>(null);
  // The runtime the PERSON chose (a tile pressed or an arrow). It is never moved to another login for them: while it cannot be
  // chosen the draft is emptied instead, so Start says "Choose a runtime first", and it is taken back when it can be again.
  // A draft that opens on the very runtime it prefers was chosen before (a kept form after a reload): it is the person's too.
  const person = useRef<string | null>(value !== '' && value === preferred ? value : null);
  const choose = (wrapper: string): void => {
    person.current = wrapper;
    onValueChange(wrapper);
  };
  // Which runtimes carry a reading too old to block them (the daemon's own refusal is not one): their line says so.
  const old = new Set(
    tiles && rostered !== null
      ? rostered
          .filter(option => readingIsOld(option, now, at => liftTime(at, now), usageAt))
          .map(option => option.wrapper)
      : [],
  );
  // Before anybody chooses: the one a link names, the machine's default, else the first one drawn (on tiles, the most left).
  const suggested =
    hintedAccountOption(offered, preferred) ??
    offered?.find(option => option.available && option.isDefault === true) ??
    (tiles && offered !== null
      ? firstDrawn(offered, order.current, now, option => old.has(option.wrapper))
      : firstUsableAccountOption(offered));
  const selected = useMemo(
    () => offered?.find(option => option.available && option.wrapper === value) ?? null,
    [offered, value],
  );

  // The draft names no runtime this machine offers: fill in the best one, or empty it. Not for the one a person chose.
  useEffect(() => {
    if (offered === null || !ready) return;
    const mine =
      tiles && person.current !== null ? offered.find(option => option.wrapper === person.current) : undefined;
    if (mine !== undefined) {
      if (mine.available) {
        if (value === '') {
          onValueChange(mine.wrapper);
          return;
        }
      } else if (value === mine.wrapper) {
        onValueChange('');
        return;
      } else if (value === '') return;
    }
    if (moving) {
      // The ferret's own login is where the draft starts. Until the person chooses, the box opens once on the ready login with the
      // most room; with none ready it is emptied and the page says so.
      if (opened.current !== (current ?? null)) {
        // Another ferret on the same panel is a new page: its login is the starting point again.
        if (opened.current !== null) person.current = null;
        opened.current = current ?? null;
        if (person.current === null && (value === '' || value === current)) {
          const other = bestOtherLogin(offered, current ?? '', now);
          const next = other?.wrapper ?? '';
          if (next !== value) onValueChange(next);
          return;
        }
      }
      // A login the person chose that is no longer offered is never replaced by another: the box is emptied, and it is theirs again if
      // that login comes back.
      const back = person.current === null ? undefined : offered.find(o => o.available && o.wrapper === person.current);
      if (value === '' && back !== undefined) {
        onValueChange(back.wrapper);
        return;
      }
      if (selected === null && value !== '') onValueChange('');
      return;
    }
    if (selected !== null) return;
    const next = suggested?.wrapper ?? '';
    // A runtime a Launch button named is the person's own choice from the moment it is filled in.
    if (tiles && next !== '' && hintedAccountOption(offered, preferred)?.wrapper === next) person.current = next;
    if (next !== value) onValueChange(next);
  }, [offered, ready, tiles, selected, suggested, preferred, value, onValueChange, moving, current, now]);

  useEffect(() => {
    onChosen(selected === null ? null : { account: selected });
  }, [selected, onChosen]);

  // Said as one string so a roster read again with the same runtimes does not tell the page twice.
  // The store keeps its last catalog while it reads again, so a roster is only SETTLED when the slice says it is
  // ready: loading, re-reading after a change event and an error all leave the offer undecided (`null`), never the
  // stale list a page could act on as if it were the machine's current runtimes.
  const settled = slice.status === 'ready';
  const usable =
    offered === null || !settled || !ready
      ? null
      : offered.filter(option => option.available).map(option => option.wrapper);
  const usableKey = usable === null ? null : JSON.stringify(usable);
  useEffect(() => {
    onOffered?.(usableKey === null ? null : (JSON.parse(usableKey) as string[]));
  }, [usableKey, onOffered]);

  const read = slice.status === 'ready' || slice.status === 'error';
  useEffect(() => {
    if (read && ready) onSettled?.();
  }, [read, ready, onSettled]);

  if (offered === null) {
    if (slice.status !== 'error') {
      return <Loading kind="bar" label="Reading this machine’s runtimes…" />;
    }
    return (
      <div className="grid gap-xs">
        <input
          className="kt-input w-full font-mono"
          id={fallbackId}
          onChange={event => onValueChange(event.target.value)}
          placeholder={fallbackPlaceholder}
          value={value}
        />
        <p className="m-0 text-meta leading-base text-warn" role="alert">
          {slice.error ?? 'this daemon’s runtimes could not be read'} Type a runtime name instead.
        </p>
      </div>
    );
  }
  if (offered.length === 0) return noAccounts;
  if (!ready) return <Loading kind="bar" label="Reading this machine’s runtimes…" />;
  if (tiles)
    order.current = tileOrder(
      offered,
      option => option.available,
      order.current,
      now,
      option => old.has(option.wrapper),
    );
  // Once it could be chosen on this page it keeps its tile: a login that runs out while somebody looks greys in place.
  for (const option of offered) if (option.available) shown.current.add(option.wrapper);
  const drawn = order.current.flatMap(wrapper => {
    const option = offered.find(candidate => candidate.wrapper === wrapper);
    return option === undefined ? [] : [{ option, blocked: option.unavailableReason, old: old.has(option.wrapper) }];
  });
  const daemon = currentDaemon();

  return (
    <div className="grid gap-xs">
      {tiles && offered.every(option => !option.available) ? (
        <div
          className="flex flex-wrap items-center justify-between gap-sm"
          data-runtime-none-can-start=""
          role="status"
        >
          <p className="m-0 min-w-[12rem] flex-1 text-ui leading-base text-fg-soft">
            {noneCanStartWords(offered, now, at => liftTime(at, now))}
          </p>
          {daemon !== null && offered.some(needsSetup) ? (
            <Button
              data-runtime-set-up=""
              onClick={() => goInApp(daemonSettingsHref(daemon, 'runtimes', 'runtimes'))}
              type="button"
              variant="primary"
            >
              {noneCanStartButton(offered)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {tiles ? (
        <RuntimeTiles
          id={fallbackId}
          labelId={labelId}
          now={now}
          onChange={choose}
          tiles={drawn.filter(tile => shown.current.has(tile.option.wrapper))}
          folded={drawn.filter(tile => !shown.current.has(tile.option.wrapper))}
          href={daemon === null ? undefined : daemonSettingsHref(daemon, 'runtimes', 'runtimes')}
          onFollow={followInApp}
          value={selected?.wrapper ?? ''}
        />
      ) : (
        <div className="grid min-w-0 max-w-sm gap-xs" data-runtime-select="">
          <SelectBox
            className={cn('w-full', WRAPPING_SELECT)}
            id={fallbackId}
            label={label}
            onChange={choose}
            options={
              current === undefined
                ? harnessGroups(offered).flatMap(group =>
                    group.options.map(account => ({ ...optionOf(account, now), group: group.label })),
                  )
                : moveListOrder(offered, current, now).map(account => ({
                    ...optionOf(account, now),
                    hint: moveRowHint(account, current, now),
                  }))
            }
            placeholder={current === undefined ? 'Choose a runtime' : 'Choose a login'}
            value={selected?.wrapper ?? ''}
          />
          {current === undefined ? (
            selected === null ? null : (
              <ChosenReadout account={selected} now={now} />
            )
          ) : selected === null ? (
            <p className="m-0 text-meta leading-base text-muted" data-runtime-none-ready="">
              {emptyBoxLine(offered, current, now)}
            </p>
          ) : (
            <p className="m-0 text-meta leading-base text-muted" data-runtime-left="">
              {leftLine(selected, now)}
            </p>
          )}
          <BlockedNote blocked={offered.filter(option => !option.available)} />
        </div>
      )}
      {offerHealthCheck ? (
        <div className="flex flex-wrap items-center gap-sm" data-picker-health={slice.healthStatus}>
          <Button
            aria-busy={slice.healthStatus === 'loading' || undefined}
            disabled={slice.healthStatus === 'loading'}
            onClick={() => void store.checkHealth().catch(() => undefined)}
            size="sm"
            type="button"
          >
            <Activity aria-hidden="true" className="shrink-0" size={14} />
            {slice.healthStatus === 'loading' ? 'Checking…' : 'Check now'}
          </Button>
          <span className="min-w-0 text-meta leading-base text-muted">
            Checks sign-ins and read-only provider status. It does not ask a model and uses no inference quota.
          </span>
        </div>
      ) : null}
      {slice.status === 'error' && slice.error !== null ? (
        <p className="m-0 text-meta leading-base text-warn" role="status">
          {slice.error} The runtimes shown may be out of date.
        </p>
      ) : null}
      {usageError === null ? null : (
        <p className="m-0 text-meta leading-base text-muted" data-picker-advisory="" role="status">
          {usageError} A runtime with no reading shows no quota rather than a percentage.
        </p>
      )}
    </div>
  );
}
