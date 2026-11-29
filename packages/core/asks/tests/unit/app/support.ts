/**
 * The app half's test world: the REAL Asks daemon half over a real state folder (`asksHalf`), reached through a client
 * with the browser's call shape. Every payload the view reads is what the core route answers, and every answer it sends
 * lands on the core route — nothing here fakes either.
 */
import { ferretStanding, deviceStanding } from '@ferretry/core-gate/contract/testing';
import type { FerretId } from '@ferretry/kernel/contract';
import type { AsksClient } from '../../../app/features/asks/asks-api.ts';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  agendaLedgerDocument,
  applyAgendaCommand,
  applyAgendaCommandToSession,
} from '../../../daemon/lib/agenda/state-machine.ts';
import { agendaFilePath } from '../../support/daemon/agenda-state.ts';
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

const AT = '2026-11-06T09:00:00.000Z';

/**
 * A state folder whose ferret `f1` already holds `CHOICE` with a try-it task ask open beside it (what a task's gate
 * writes; no route lets a ferret attach one), for `world(home)` to read.
 */
export async function homeWithTaskAsk(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'asks-view-'));
  const actor = { kind: 'agent', sessionId: 'f1', name: null } as const;
  const raised = applyAgendaCommandToSession(null, 'f1', {
    action: 'raise',
    actor,
    request: { source: 'agent-raised', sourceRef: null, ...CHOICE } as never,
    at: AT,
  });
  if (!raised.ok) throw new Error(raised.error.message);
  const attached = applyAgendaCommand(raised.ledger, {
    action: 'card-ask',
    actor: { kind: 'daemon', cause: 'system' },
    id: 'A1',
    operation: {
      kind: 'attach',
      ask: {
        gate: {
          cardId: 'F12',
          laneId: 'to-test',
          laneName: 'To test',
          entry: 3,
          projectId: 'p1',
          cardTitle: 'Badge',
          options: [{ id: 'done', label: 'Done', outcome: 'close' as const }],
        },
      },
    },
    at: AT,
  });
  if (!attached.ok) throw new Error(attached.error.message);
  // A ferret-raised ask starts in discussion; surfacing it puts it on the owner's queue.
  const surfaced = applyAgendaCommand(attached.ledger, { action: 'surface', actor, id: 'A1', at: AT });
  if (!surfaced.ok) throw new Error(surfaced.error.message);
  const file = agendaFilePath(root, 'f1', 'agenda.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, agendaLedgerDocument(surfaced.ledger));
  return root;
}

export async function world(home?: string) {
  const half = await asksHalf({}, home === undefined ? {} : { home });
  const calls: Call[] = [];
  /** A read the next call refuses with this, once (a step-up the owner has not confirmed yet). */
  const refuse: { next: unknown } = { next: undefined };
  const client: AsksClient = {
    call: async <Answer = unknown>(
      route: string,
      init?: { readonly params?: Readonly<Record<string, string>>; readonly body?: unknown; readonly quiet?: boolean },
    ): Promise<Answer> => {
      calls.push({ route, params: init?.params, body: init?.body, quiet: init?.quiet });
      if (refuse.next !== undefined) {
        const refusal = refuse.next;
        if (init?.quiet === true) throw refusal;
        refuse.next = undefined;
      }
      if (route === 'GET /v1/ferrets') return ferrets.map(id => ({ id, name: `ferret ${id}` })) as Answer;
      const answered = await half.call(route, init?.params ?? {}, init?.body, deviceStanding('phone'));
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
    /** A ferret raises an ask and surfaces it to the owner's queue (a ferret-raised ask starts in discussion). */
    raise: async (ferret: string, raise: object): Promise<string> => {
      if (!ferrets.includes(ferret)) ferrets.push(ferret);
      const standing = ferretStanding(ferret as FerretId);
      const raised = await half.call(BOARD, { ferretId: ferret }, raise, standing);
      if (raised.status !== 200) throw new Error(`raise refused: ${raised.body}`);
      const id = raised.json<{ items: { id: string }[] }>().items.at(-1)?.id ?? '';
      const surfaced = await half.call(BOARD, { ferretId: ferret }, { action: 'surface', id }, standing);
      if (surfaced.status !== 200) throw new Error(`surface refused: ${surfaced.body}`);
      return id;
    },
    /** The board as the core route answers it: what the ferret would read back. */
    board: async (ferret: string) =>
      (await half.call('GET /v1/ferrets/:ferretId/agenda', { ferretId: ferret })).json<{
        items: { id: string; ownerAnswer?: { response: unknown } }[];
      }>(),
  };
}
