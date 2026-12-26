/**
 * THE NUMBER ON THE REQUESTS ENTRY (`shell.navBadges.asks`): this machine's share of what waits on the owner, from {@link waitingCount}, the
 * count the page itself uses. The shell builds one per paired daemon over its background client and draws the SUM.
 *
 * With the Agenda ON it is the open Requests alone; with it OFF the Requests and the questions and asks that wait (nothing else tells him that
 * something waits). Whether the Agenda is on is the machine's own word for the plugin, the client's `standing('agenda')` (the source the page's
 * wording already follows); a standing not read yet is not "off", so only the Requests are counted until it is. The number follows the standing
 * live: switch the Agenda on and the questions and asks leave it without a reload.
 *
 * The reads are QUIET and start when the shell subscribes. A read that fails keeps the last number; the last unsubscribe stops it. A list with more
 * behind it is a floor (`n+`).
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { AsksChangedV2, type OpenQuestions } from '../../../contract/v2/index.ts';
import { readEveryBoard } from '../asks/asks-api.ts';
import { readRequestRows } from './requests-rows.ts';
import { type WaitingParts, waitingCount } from './waiting-count.ts';

/** The shortest gap between two reads: a burst of changes is one read. */
export const REQUESTS_BADGE_REFRESH_MIN_MS = 750;

/** What the client says of a plugin's standing on this machine, when it can (the shell's own client; a stand-in need not). */
interface StandingSource {
  readonly standing?: (id: string) => { readonly state: string; readonly reason?: string };
  readonly onChange?: (listener: () => void) => () => void;
}

type BadgeClient = Pick<PluginClient, 'call' | 'subscribe'> & StandingSource;

/** The shape the shell takes (`NavBadge`): this machine's share, whether it is a floor, and a way to hear it change. */
export interface RequestsBadge {
  readonly count: () => number;
  readonly partial: () => boolean;
  readonly subscribe: (changed: () => void) => () => void;
}

const AGENDA = 'agenda';

/** The clock and the timer the burst of changes is held by; a test hands its own. */
export interface BadgeEnvironment {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

export const browserBadgeEnvironment: BadgeEnvironment = {
  now: () => Date.now(),
  setTimer: (run, ms) => setTimeout(run, ms),
  clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** The machine says the Agenda plugin is off or not built in: never while the plugin list is unread or unreadable. */
const agendaOffOf = (client: StandingSource): boolean => {
  const standing = client.standing?.(AGENDA);
  return standing?.state === 'blocked' && (standing.reason === 'off' || standing.reason === 'missing');
};

export function requestsBadgeOf(
  client: BadgeClient,
  environment: BadgeEnvironment = browserBadgeEnvironment,
): RequestsBadge {
  const listeners = new Set<() => void>();
  let parts: Omit<WaitingParts, 'agendaOn'> = { requests: [], asks: [], questions: 0 };
  let floor = false;
  let out = false;
  let again = false;
  let last = 0;
  let timer: unknown;
  const stops: (() => void)[] = [];

  const tell = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const read = (): void => {
    if (out) {
      again = true;
      return;
    }
    out = true;
    last = environment.now();
    const off = agendaOffOf(client);
    const reading = Promise.all([
      readRequestRows(client, { quiet: true }),
      off ? readEveryBoard(client, { quiet: true }) : Promise.resolve(undefined),
      off ? client.call<OpenQuestions>('GET /v1/questions', { query: {}, quiet: true }) : Promise.resolve(undefined),
    ]);
    reading.then(
      ([rows, boards, questions]) => {
        out = false;
        const next = {
          requests: rows.open,
          asks: boards === undefined ? [] : boards.asks.map(ask => ({ id: ask.item.id })),
          questions: questions === undefined ? 0 : questions.questions.length,
        };
        const nextFloor = rows.moreOpen || questions?.more === true;
        const moved =
          next.requests.length !== parts.requests.length ||
          next.asks.length !== parts.asks.length ||
          next.questions !== parts.questions ||
          nextFloor !== floor;
        parts = next;
        floor = nextFloor;
        if (moved) tell();
        if (again) {
          again = false;
          schedule();
        }
      },
      () => {
        out = false;
      },
    );
  };
  const schedule = (): void => {
    if (timer !== undefined) return;
    const wait = Math.max(0, REQUESTS_BADGE_REFRESH_MIN_MS - (environment.now() - last));
    timer = environment.setTimer(() => {
      timer = undefined;
      read();
    }, wait);
  };

  return {
    // Counted from what was last read and the machine's word NOW: switching the Agenda on takes the questions and asks out at once.
    count: () => waitingCount({ ...parts, agendaOn: !agendaOffOf(client) }),
    partial: () => floor,
    subscribe: changed => {
      listeners.add(changed);
      if (listeners.size === 1) {
        stops.push(client.subscribe(AsksChangedV2, schedule));
        const standingStop = client.onChange?.(() => {
          tell();
          schedule();
        });
        if (standingStop !== undefined) stops.push(standingStop);
        read();
      }
      return () => {
        listeners.delete(changed);
        if (listeners.size > 0) return;
        for (const stop of stops.splice(0)) stop();
        if (timer !== undefined) environment.clearTimer(timer);
        timer = undefined;
      };
    },
  };
}
