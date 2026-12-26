/**
 * Made-up Requests for the Requests page's rows: the list route's rows (what the machine marks as a Request, `request-rows.ts`), and a client
 * that answers `GET /v1/requests/rows` with them and records the two acts (Later, put away). Nothing here is a real person's or machine's.
 */
import { type AskRow, AskRowSchema } from '../../../contract/v2/index.ts';
import type { AsksClient } from '../../../app/features/asks/asks-api.ts';

export const requestRow = (id: string, over: Partial<AskRow> = {}): AskRow =>
  AskRowSchema.parse({
    id,
    ref: `^${id}`,
    type: 'notice',
    state: 'open',
    title: `Request ${id}`,
    urgency: 2,
    waiting: 'owner',
    about: { kind: 'machine' },
    raisedBy: 'daemon',
    raiser: 'accounts',
    at: '2026-12-25T10:00:00.000Z',
    request: 'own',
    ...over,
  });

/** The six kinds of Request the page must show once each, whatever the Agenda is doing. */
export const KINDS = {
  code: requestRow('A11', { type: 'input', raiser: 'vault', title: 'Enter the code for the deploy' }),
  phone: requestRow('A12', { raiser: 'accounts', title: 'Approve the sign-in on your phone' }),
  deviceCode: requestRow('A13', { raiser: 'accounts', title: 'Enter this device code: ABCD-1234' }),
  endedLogin: requestRow('A14', { raiser: 'logins', title: 'The login for Example Cloud ended', putAway: true }),
  held: requestRow('A15', { raiser: 'kernel', title: 'A setting is held until you allow it' }),
  allow: requestRow('A16', {
    type: 'permission',
    raiser: 'conversation',
    raisedBy: 'agent',
    from: 'ferret-1',
    title: 'Allow the command: npm install',
  }),
  github: requestRow('A17', {
    raiser: 'git-accounts',
    title: 'The GitHub account example-user is signed out',
    putAway: true,
  }),
} as const;

export interface RowsWorld {
  readonly client: AsksClient;
  readonly calls: {
    readonly route: string;
    readonly params?: Readonly<Record<string, string>>;
    readonly body?: unknown;
  }[];
  /** What the list route answers next (replaced by a press). */
  rows: { open: readonly AskRow[]; later?: readonly AskRow[]; ended: readonly AskRow[]; moreOpen?: true };
  /** When set, the next Later / Bring back is refused with this sentence (once). */
  refuse?: string;
  /** A change the daemon would announce (`AsksChangedV2`). */
  announce: () => void;
}

/** A client over a made-up list: the rows route, the two acts, and nothing else (every other route answers an empty board). */
export function rowsWorld(
  rows: RowsWorld['rows'],
  inner?: AsksClient,
  ferrets: readonly { id: string; name: string }[] = [],
): RowsWorld {
  const calls: RowsWorld['calls'][number][] = [];
  const handlers = new Set<() => void>();
  const world: RowsWorld = {
    calls,
    rows,
    announce: () => {
      for (const handler of [...handlers]) handler();
    },
    client: {
      call: async <Answer = unknown>(
        route: string,
        init?: { readonly params?: Readonly<Record<string, string>>; readonly body?: unknown },
      ): Promise<Answer> => {
        calls.push({
          route,
          ...(init?.params === undefined ? {} : { params: init.params }),
          ...(init?.body === undefined ? {} : { body: init.body }),
        });
        if (route === 'GET /v1/requests/rows') return world.rows as Answer;
        if (route === 'POST /v1/requests/:id/later' && world.refuse !== undefined) {
          const sentence = world.refuse;
          delete world.refuse;
          throw new Error(sentence);
        }
        if (route === 'POST /v1/requests/:id/later') {
          const id = init?.params?.id;
          const asked = init?.body as { until: string | null } | undefined;
          const until = asked?.until ?? null;
          const parked = world.rows.later ?? [];
          const row = [...world.rows.open, ...parked].find(each => each.id === id);
          const rest = world.rows.open.filter(each => each.id !== id);
          world.rows =
            until === null
              ? {
                  ...world.rows,
                  open: row === undefined ? rest : [row, ...rest],
                  later: parked.filter(each => each.id !== id),
                }
              : {
                  ...world.rows,
                  open: rest,
                  later: row === undefined ? parked : [...parked, { ...row, waiting: 'snoozed', snoozedUntil: until }],
                };
          return { later: until } as Answer;
        }
        if (route === 'POST /v1/requests/:id/put-away') {
          world.rows = { ...world.rows, open: world.rows.open.filter(row => row.id !== init?.params?.id) };
          return { putAway: true } as Answer;
        }
        if (inner !== undefined) return await inner.call<Answer>(route, init as never);
        if (route === 'GET /v1/ferrets') return ferrets as Answer;
        if (route === 'GET /v1/questions') return { questions: [], more: false } as Answer;
        throw new Error(`unexpected ${route}`);
      },
      subscribe: (_event, handler) => {
        handlers.add(handler as () => void);
        return () => handlers.delete(handler as () => void);
      },
    },
  };
  return world;
}
