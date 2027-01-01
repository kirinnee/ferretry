/**
 * HYPERMEDIA IN THE FERRET'S MODES MENU (`panels.hypermedia`, slot `conversation.modes`; lead decision Q2): one "Hypermedia"
 * switch for the ferret the toolbar is for; what the switch did is the page's own line
 * (docs/hypermedia.md). Today it was a menuitemcheckbox in the ferret's Actions menu, which is Ferrets'.
 *
 * The switch decides only what the ferret is TOLD — that it may explain with diagrams, drawings, interactive pages and
 * media. Its instructions were fixed when it started, so a change takes effect at its next launch and nothing is sent
 * to it; the daemon's own `note` says so, and the panel shows it.
 *
 * The state is what the daemon says the ferret is told now (its own switch, else the mode default: on for interactive,
 * off for auto).
 * Once the daemon answered a switch, that answer is what the toggle shows, so it never flips back under the reader. An answer that got lost is
 * looked up again, and what is true is said (`pressMode`). A first reading that failed says so and can be asked for again.
 */

import { controlState, daemonOfClient, keptFirst, useAhead, useViewPlace } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ActionButton, Button, pageLines } from '@ferretry/app/ui';
import { Shapes } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConversationClient } from '../client.ts';
import '../compact-at/compact-at.css';
import { plainReading, pressedLine, pressMode } from '../../contract/index.ts';
import { patchFerretHypermedia, readFerretHypermedia } from './hypermedia-api.ts';

/** The route a switch sends: what this device may do with it is the panel's whole authority. */
const HYPERMEDIA_ROUTE = 'PATCH /v1/ferrets/:ferretId/hypermedia';

/**
 * The panel for one ferret; nothing without one, and nothing for a connection that cannot control it (today's
 * `if (!context.canControl) return null`): the view's place (shell contract S1) says what this device may do with the
 * switch's route, and a control the daemon said it may not have is not drawn. Outside a per-daemon view (a suite)
 * there is no place, and the daemon's own refusal is the answer.
 */
export function HypermediaPanel({ subject }: { readonly subject?: string }) {
  const client = useConversationClient();
  const place = useViewPlace();
  const state = place === null ? undefined : controlState(place.authorityOf(HYPERMEDIA_ROUTE));
  if (subject === undefined || state?.shown === false) return null;
  return (
    <HypermediaSwitch
      client={client}
      ferretId={subject}
      enabled={state?.enabled ?? true}
      {...(state?.note === undefined ? {} : { blocked: state.note })}
      press={place?.press ?? (act => act())}
    />
  );
}

function HypermediaSwitch({
  client,
  ferretId,
  enabled,
  blocked,
  press,
}: {
  readonly client: Pick<PluginClient, 'call'>;
  readonly ferretId: string;
  readonly enabled: boolean;
  /** Why the switch is off for now (the first grants read, an unreadable answer); absent when it is on. */
  readonly blocked?: string;
  /** Runs the switch: on a locked machine the unlock is asked first. */
  readonly press: <T>(act: () => Promise<T>) => Promise<T | undefined>;
}) {
  const held = useRef(false);
  const [on, setOn] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  /** The look whose answer counts: an older one, or one of a panel that is gone or for another ferret now, is let go. */
  const counts = useRef<symbol | undefined>(undefined);
  /** A press here was answered: that answer is what the toggle shows. */
  const pressedHere = useRef(false);
  const ahead = useAhead();
  const look = useCallback(async () => {
    const mine = Symbol('look');
    counts.current = mine;
    const show = (value: boolean): void => {
      if (counts.current === mine && !pressedHere.current) setOn(value);
    };
    // What this device keeps stands first; what a press here was answered wins over both.
    const value = await keptFirst(client, from => readFerretHypermedia(from, ferretId), show, { ahead }).catch(
      () => undefined,
    );
    if (value !== undefined) show(value);
    else if (counts.current === mine) setFailed(true);
  }, [client, ferretId, ahead]);
  useEffect(() => {
    setFailed(false);
    pressedHere.current = false;
    void look();
    return () => {
      counts.current = undefined;
    };
  }, [look]);

  /** Switches it, and says in the page's line what is true after it. */
  const tap = useCallback(
    async (next: boolean) => {
      if (held.current) return;
      held.current = true;
      const about = { daemon: daemonOfClient(client), ferret: ferretId, act: 'hypermedia' };
      pageLines.drop(about);
      setBusy(true);
      const pressed = await pressMode('Hypermedia', next, {
        write: async () => {
          const result = await press(() => patchFerretHypermedia(client, ferretId, next));
          // The unlock was put away: nothing was sent.
          if (result === undefined)
            throw Object.assign(new Error('this machine wants your passkey first.'), { status: 403 });
          return { ferret: ferretId, enabled: next, ...result };
        },
        read: async () => plainReading('Hypermedia', await readFerretHypermedia(client, ferretId)),
      });
      const { enabled: stands } = pressed;
      if (stands !== undefined) {
        pressedHere.current = true;
        setOn(stands);
      }
      pageLines.say(about, pressedLine(pressed));
      held.current = false;
      setBusy(false);
    },
    [client, ferretId, press],
  );

  return (
    <div className="fy-toolbar-panel" data-hypermedia-panel="">
      <Button
        busy={busy}
        icon={<Shapes aria-hidden="true" size={14} />}
        size="sm"
        aria-pressed={on === true}
        className="kt-btn kt-btn--sm"
        data-hypermedia-switch={on === undefined ? 'unknown' : on ? 'on' : 'off'}
        disabled={on === undefined || busy || !enabled}
        onClick={() => on !== undefined && void tap(!on)}
        title={blocked}
        type="button"
      >
        <span>Hypermedia</span>
        <span className="text-muted">
          {on === undefined ? (failed ? 'Could not read it' : '…') : on ? 'On' : 'Off'}
        </span>
      </Button>
      {on === undefined && failed ? (
        <ActionButton size="sm" data-hypermedia-again="" onAction={look}>
          Try again
        </ActionButton>
      ) : null}
    </div>
  );
}
