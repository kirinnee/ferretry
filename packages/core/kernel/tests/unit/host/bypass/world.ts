/** The way past a no with a pretend Requests service: what is raised, told and ended stands in lists a row reads. */
import { headersFrom, jsonResponse, queryFrom, type ApiRequest, type ApiResponse } from '../../../../contract/http.ts';
import type { FerretId } from '../../../../contract/ids.ts';
import type { CallContext } from '../../../../contract/route.ts';
import { bypass } from '../../../../host/bypass/bypass.ts';
import { runInCall } from '../../../../host/call-scope.ts';
import type { ApplyingBypass, BypassQuestion, HeldRequestAsks } from '../../../../host/config/held-requests.ts';
import { scopedLog } from '../../../../host/log.ts';

export const FERRET = 'f-1' as FerretId;

export const call = (
  method: string,
  path: string,
  body?: unknown,
  headers: Readonly<Record<string, string>> = {},
): ApiRequest =>
  ({
    method,
    path,
    query: queryFrom([]),
    headers: headersFrom(headers),
    arrival: { kind: 'local', privileged: true },
    text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  }) as unknown as ApiRequest;

export const refusal = (code = 'owner_only', error = 'only a person does this'): ApiResponse =>
  jsonResponse({ error, code }, 403);

type Row = { id: string; raiseKey: string; closeReason?: string; note?: string; open: boolean };

/** Requests that outlive a restart: give the same ones to a second world. */
export interface Shelf {
  readonly rows: Row[];
}

export function world(
  options: {
    readonly shelf?: Shelf;
    readonly answer?: (request: ApiRequest) => Promise<ApiResponse> | ApiResponse;
    readonly standing?: 'here' | 'away' | 'ended' | 'gone';
    readonly lead?: FerretId;
  } = {},
) {
  const shelf = options.shelf ?? { rows: [] };
  const raised: BypassQuestion[] = [];
  const told: { ferret: string; text: string; id: string }[] = [];
  /** The open questions a ferret asked once more. */
  const again: string[] = [];
  const ran: ApiRequest[] = [];
  const timers: { ms: number; fn: () => void }[] = [];
  let apply:
    | ((answer: ApplyingBypass) => Promise<'applied' | { readonly did: string } | { readonly refused: string }>)
    | undefined;
  let count = 0;
  const state = {
    standing: options.standing ?? ('here' as 'here' | 'away' | 'ended' | 'gone'),
    askedAgainFails: false,
  };
  const asks: HeldRequestAsks = {
    raise: async (input, { raiseKey }) => {
      raised.push(input);
      const id = `A${String(shelf.rows.length + 1)}`;
      shelf.rows.push({ id, raiseKey, open: true });
      return id;
    },
    close: async (id, { reason, note }) => {
      const row = shelf.rows.find(each => each.id === id);
      if (row !== undefined)
        Object.assign(row, { open: false, closeReason: reason, ...(note === undefined ? {} : { note }) });
    },
    tell: async (ferret, text, id) => {
      if (told.some(each => each.id === id)) return 'known';
      told.push({ ferret, text, id });
      return 'queued';
    },
    find: async query => ({
      rows: shelf.rows.filter(row => row.open && row.raiseKey.startsWith(query.keyPrefix ?? '')),
      next: null,
    }),
    show: async id => shelf.rows.find(row => row.id === id),
    askedAgain: async id => {
      again.push(id);
      if (state.askedAgainFails) throw new Error('the store is busy');
      return true;
    },
    registerSource: source => {
      apply = source.apply;
    },
  };
  const way = bypass({
    asks: () => asks,
    ferrets: () => ({
      callsignOf: ferret => ({ [FERRET]: 'wren', 'f-0': 'robin', 'f-2': 'otis' })[ferret as string],
      standingOf: () => state.standing,
      leadOf: () => options.lead,
    }),
    dispatch: async (request, yes) => {
      // The names on a card are read with the ferret's own call; that is no act, and stands in no list.
      if (request.path === '/v1/projects')
        return jsonResponse([
          { id: 'alpha', name: 'garden' },
          { id: 'odd', name: '[x](http://y) z' },
        ]);
      ran.push(request);
      // What the door gave for a yes runs in place of its handler, as the dispatcher does it.
      if (yes !== undefined) return await yes.run({ request, params: new Map() } as unknown as CallContext);
      return (await options.answer?.(request)) ?? jsonResponse({ ok: true });
    },
    binary: 'fy',
    random: () => `${(++count).toString(16).padStart(6, 'a')}-0000`,
    after: (ms, fn) => {
      const timer = { ms, fn };
      timers.push(timer);
      return () => {
        const at = timers.indexOf(timer);
        if (at >= 0) timers.splice(at, 1);
      };
    },
    log: scopedLog(() => {}, 'test'),
  });
  const stop = way.start();
  /** The refusal as the ferret reads it. */
  const refused = async (
    request: ApiRequest,
    key = `${request.method} ${request.path}`,
    response = refusal(),
    ferret = FERRET,
  ) => {
    const answer = await way.offer({ request, key, owner: 'Projects' }, ferret, response);
    return JSON.parse(answer.body) as { error: string; code: string; bypass?: string };
  };
  const press = async (
    ask: string,
    answer: ApplyingBypass['answer'],
    presser: ApiRequest = call('POST', '/v1/agendas/A1/answer', {}, { 'x-device': 'phone', 'x-fy-request-id': 'p-1' }),
  ) => {
    // The world looks once by itself when it starts; the answer comes after that.
    await Bun.sleep(0);
    const raiseKey = shelf.rows.find(row => row.id === ask)?.raiseKey;
    return await runInCall({ actor: 'owner-viewer', request: presser }, async () =>
      apply === undefined ? 'applied' : await apply({ ask, answer, ...(raiseKey === undefined ? {} : { raiseKey }) }),
    );
  };
  const tick = async (ms: number) => {
    for (const timer of timers.filter(each => each.ms === ms)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
    await Bun.sleep(0);
  };
  return { way, refused, press, tick, raised, told, ran, shelf, state, again, stop };
}

export const ALLOW = { effect: 'choose', choice: 'Allow' } as const;
export const NO = { effect: 'choose', choice: 'No' } as const;
