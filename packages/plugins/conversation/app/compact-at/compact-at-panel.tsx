/**
 * COMPACT MEMORY AT IN THE FERRET'S MODES MENU (`panels.compact-at`, slot `conversation.modes`): one "Compact memory at" button
 * that opens {@link CompactAtForm} for the ferret the toolbar is for (docs/compact-at.md). Today this was a row of the
 * ferret's Actions menu; the menu is Ferrets', so the row is this panel now, with the same form and words.
 *
 * The value is a launch setting, so a change reaches a running ferret at its next launch; the daemon's own `note`
 * says so. That note and a refusal are the page's own line (`pageLines`): the menu may be shut before the daemon answers.
 * The form opens on the ferret's own size. Without one nobody here knows what its runtime sets, so no choice is marked and
 * the daemon's sentence says it: Auto is never shown as chosen when it may not be.
 */

import { controlState, daemonOfClient, keptFirst, useAhead, useViewPlace } from '@ferretry/app';
import { Loading, pageLines } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Gauge } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { type CompactAt, describeCompactAt, type FerretCompactAt } from '../../contract/index.ts';
import { useConversationClient } from '../client.ts';
import { getFerretCompactAt, patchFerretCompactAt } from './compact-at-api.ts';
import { CompactAtForm, type CompactAtFormHost } from './compact-at-form.tsx';

/** Why the ferret's own size is not used, when the daemon says that it runs on Auto all the same. */
const unusedOf = (read: FerretCompactAt): string | undefined =>
  typeof read.own === 'number' && read.effective === 'auto' ? read.note : undefined;

/** Whether what a launch would use is not known: no size of its own, and the answer names no other. */
const unknownOf = (read: FerretCompactAt): boolean => read.own === undefined && read.effective === 'auto';

/** The route a save sends: what this device may do with it is the panel's whole authority. */
const COMPACT_AT_ROUTE = 'PATCH /v1/ferrets/:ferretId/compact-at';

/**
 * The panel for one ferret; nothing without one (a toolbar drawn with no subject), and nothing for a connection that
 * cannot control it (today's `if (!context.canControl) return null`): the view's place (shell contract S1) says what
 * this device may do with the save's route, and a control the daemon said it may not have is not drawn. Outside a
 * per-daemon view (a suite) there is no place, and the daemon's own refusal is the answer.
 */
export function CompactAtPanel({ subject }: { readonly subject?: string }) {
  const client = useConversationClient();
  const place = useViewPlace();
  const state = place === null ? undefined : controlState(place.authorityOf(COMPACT_AT_ROUTE));
  if (subject === undefined || state?.shown === false) return null;
  return (
    <CompactAtControl
      client={client}
      ferretId={subject}
      enabled={state?.enabled ?? true}
      {...(state?.note === undefined ? {} : { note: state.note })}
      press={place?.press ?? (act => act())}
    />
  );
}

function CompactAtControl({
  client,
  ferretId,
  enabled,
  note: blocked,
  press,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly ferretId: string;
  readonly enabled: boolean;
  /** Why the control is off for now (the first grants read, an unreadable answer); absent when it is on. */
  readonly note?: string;
  /** Runs the save: on a locked machine the unlock is asked first. */
  readonly press: <T>(act: () => Promise<T>) => Promise<T | undefined>;
}) {
  const formId = useId();
  const [open, setOpen] = useState(false);
  // The ferret's own value as last answered or saved; `undefined` while unread or when it follows the default.
  const [own, setOwn] = useState<CompactAt | undefined>(undefined);
  const [unused, setUnused] = useState(false);
  // A size saved here was answered: a read that was under way does not take it back.
  const savedHere = useRef(false);
  const ahead = useAhead();
  useEffect(() => {
    let live = true;
    savedHere.current = false;
    const show = (read: FerretCompactAt): void => {
      if (!live || savedHere.current) return;
      setOwn(read.own);
      setUnused(unusedOf(read) !== undefined);
    };
    keptFirst(client, from => getFerretCompactAt(from, ferretId), show, { ahead }).then(show, () => undefined);
    return () => {
      live = false;
    };
  }, [client, ferretId, ahead]);

  const saved = (value: CompactAt): void => {
    savedHere.current = true;
    setOwn(value);
    setUnused(false);
  };
  const about = { daemon: daemonOfClient(client), ferret: ferretId, act: 'compact-at' };
  const host: CompactAtFormHost = {
    close: () => setOpen(false),
    notify: note => pageLines.say(about, { kind: 'answer', says: `: ${note}` }),
    refused: reason =>
      pageLines.say(about, {
        kind: 'refused',
        says: `’s memory size was not changed: ${reason instanceof Error ? reason.message : String(reason)}`,
      }),
  };
  return (
    <div className="fy-toolbar-panel" data-compact-at-panel="">
      <button
        aria-controls={formId}
        aria-expanded={open}
        className="kt-btn kt-btn--sm"
        disabled={!enabled}
        onClick={() => setOpen(current => !current)}
        title={blocked}
        type="button"
      >
        <Gauge aria-hidden="true" size={14} />
        <span>Compact memory at…</span>
        <span className="text-muted">
          {own === undefined ? 'Default' : `${describeCompactAt(own)}${unused ? ' (not used)' : ''}`}
        </span>
      </button>
      {open ? (
        <fieldset className="kt-panel fy-action-form m-0 min-w-0" id={formId} aria-label="Compact memory at">
          <CompactAtLoader
            client={client}
            ferretId={ferretId}
            host={host}
            onSaved={saved}
            own={own}
            press={act => {
              pageLines.drop(about);
              return press(act);
            }}
          />
        </fieldset>
      ) : null}
    </div>
  );
}

/** What the form says when the setting could not be read: a choice made there is saved all the same. */
const NOT_READ = 'The current setting could not be read. You can still choose one.';

/** What a save says when the person dismissed the machine's unlock, so nothing was sent. */
const NOT_UNLOCKED = 'this machine wants your passkey first.';

/** Reads what a launch would use now, then draws the form on it; if the read fails the form still works. */
export function CompactAtLoader({
  client,
  host,
  own,
  onSaved,
  ferretId,
  press = act => act(),
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly host: CompactAtFormHost;
  readonly own: CompactAt | undefined;
  readonly onSaved: (value: CompactAt) => void;
  readonly ferretId: string;
  /** Runs the save (the view place's `press`); absent, the save is sent as it is. */
  readonly press?: <T>(act: () => Promise<T>) => Promise<T | undefined>;
}) {
  const [reading, setReading] = useState<FerretCompactAt | 'pending' | 'unavailable'>('pending');
  useEffect(() => {
    let live = true;
    getFerretCompactAt(client, ferretId).then(
      read => live && setReading(read),
      () => live && setReading('unavailable'),
    );
    return () => {
      live = false;
    };
  }, [client, ferretId]);

  if (reading === 'pending') return <Loading compact kind="page" label="Reading the current setting…" />;
  const unknown = reading === 'unavailable' || unknownOf(reading);
  const standing = reading === 'unavailable' ? NOT_READ : unknown ? reading.note : unusedOf(reading);
  return (
    <CompactAtForm
      current={reading === 'unavailable' ? own : reading.own}
      following={unknown ? undefined : reading.effective}
      {...(standing === undefined ? {} : { standing })}
      host={host}
      save={async wanted => {
        const result = await press(() => patchFerretCompactAt(client, ferretId, wanted));
        // A dismissed unlock sent nothing: the form stays open on what was asked, and says so.
        if (result === undefined) throw new Error(NOT_UNLOCKED);
        onSaved(wanted);
        return { note: result.note };
      }}
      window={reading === 'unavailable' ? undefined : reading.window}
    />
  );
}
