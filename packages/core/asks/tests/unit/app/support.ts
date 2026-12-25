/**
 * The app half's test world: the REAL Asks daemon half over a real state folder (`asksHalf`), reached through a client
 * with the browser's call shape. Every payload the view reads is what the core route answers, and every answer it sends
 * lands on the core route — nothing here fakes either.
 */
import { ferretStanding, deviceStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AsksClient } from '../../../app/features/asks/asks-api.ts';
import { asksHalf } from '../../support/daemon/asks-half.ts';

const BOARD = 'POST /v1/ferrets/:ferretId/agenda';

const RAISE = {
  action: 'add',
  premise: 'A ferret needs the owner.',
  context: 'The work waits on this answer.',
} as const;

export const CHOICE = {
  ...RAISE,
  title: 'Pick the base branch',
  subject: 'Which base branch should the release target?',
  why: 'The ticket names two.',
  howToResolve: 'Pick one.',
  ask: {
    kind: 'multiple-choice',
    options: [{ label: 'main', description: 'the stable line' }, { label: 'develop' }],
  },
} as const;

export const REPLY = {
  ...RAISE,
  title: 'Name the release',
  subject: 'What should the release be called?',
  why: 'It goes in the changelog.',
  howToResolve: 'Type a name.',
  ask: { kind: 'open-question' },
} as const;

export const PERMISSION = {
  ...RAISE,
  title: 'Delete the old backups',
  subject: 'May I delete the backups older than a year?',
  why: 'They take 40 GB.',
  howToResolve: 'Approve or deny.',
  ask: { kind: 'permission' },
} as const;

interface Call {
  readonly route: string;
  readonly params: Readonly<Record<string, string>> | undefined;
  readonly body: unknown;
  readonly quiet: boolean | undefined;
}

/** `topics`: whether the Topics plugin runs beside Asks. */
export async function world(home?: string, topics = true) {
  const half = await asksHalf(
    topics ? { 'topics.live:topics': { live: true } } : {},
    home === undefined ? {} : { home },
  );
  const calls: Call[] = [];
  /** A read the next call refuses with this, once (a step-up the owner has not confirmed yet). */
  const refuse: { next: unknown } = { next: undefined };
  const client: AsksClient = {
    call: async <Answer = unknown>(
      route: string,
      init?: {
        readonly params?: Readonly<Record<string, string>>;
        readonly query?: Readonly<Record<string, string>>;
        readonly body?: unknown;
        readonly quiet?: boolean;
      },
    ): Promise<Answer> => {
      calls.push({ route, params: init?.params, body: init?.body, quiet: init?.quiet });
      if (refuse.next !== undefined) {
        const refusal = refuse.next;
        if (init?.quiet === true) throw refusal;
        refuse.next = undefined;
      }
      if (route === 'GET /v1/ferrets') return ferrets.map(id => ({ id, name: `ferret ${id}` })) as Answer;
      const answered = await half.call(
        route,
        init?.params ?? {},
        init?.body,
        deviceStanding('phone'),
        undefined,
        init?.query,
      );
      if (answered.status >= 400) {
        const sentence = (answered.json<{ error?: { message?: string } }>().error?.message ?? answered.body) as string;
        throw Object.assign(new Error(sentence), { status: answered.status });
      }
      return answered.json<Answer>();
    },
    subscribe: () => () => undefined,
  };
  const ferrets: string[] = [];
  return {
    half,
    client,
    calls,
    refuse,
    /** A ferret raises an ask: it is on the owner's queue at once. */
    raise: async (ferret: string, raise: object): Promise<string> => {
      if (!ferrets.includes(ferret)) ferrets.push(ferret);
      const standing = ferretStanding(ferret as FerretId);
      const raised = await half.call(BOARD, { ferretId: ferret }, raise, standing);
      if (raised.status !== 200) throw new Error(`raise refused: ${raised.body}`);
      const id = raised.json<{ items: { id: string }[] }>().items.at(-1)?.id ?? '';
      return id;
    },
    /** The board as the core route answers it: what the ferret would read back. */
    board: async (ferret: string) =>
      (await half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: ferret })).json<{
        items: { id: string }[];
        resolved: { id: string; response?: unknown }[];
      }>(),
    /** What the owner answered on a ferret's board, oldest ask first: an answered ask has left the open list for `resolved`. */
    answers: async (ferret: string): Promise<unknown[]> =>
      (await half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: ferret }))
        .json<{
          resolved: { id: string; response?: unknown }[];
        }>()
        .resolved.toSorted((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
        .map(each => each.response),
  };
}
