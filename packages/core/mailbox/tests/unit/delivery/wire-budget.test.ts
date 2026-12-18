import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { DEFAULT_SEND_PAGE, type QueuedMessage, type SendRecord } from '../../../contract/index.ts';
import { type SessionSendSubsystem, sessionSendRoutes } from '../../../daemon/lib/delivery/mounts/session-send.ts';
import { callOf } from '../../support/mount-call.ts';

/**
 * THE WIRE-BUDGET COUNTER for what a chat pulls from the mailbox on every open: the send ledger
 * (`GET /v1/ferrets/:ferretId/sends`) and the queue (`GET /v1/ferrets/:ferretId/queue`) (run by
 * `scripts/ci/counter-gates.sh`).
 *
 * Both are bounded by a COUNT of rows (`DEFAULT_SEND_PAGE`, plus every open row). A count says nothing about bytes, so
 * each answer is driven through the real route from a long ledger and the bytes that would leave the socket are
 * counted, never a time. A ledger of ordinary messages must stay inside the budget; a ledger of very large messages
 * is measured and, because no byte bound cuts it today, recorded in {@link KNOWN_UNBOUNDED} instead of being fixed here.
 */

/** The MiB every wire budget of the daemon states (`CATCHUP_MAX_BYTES`, `LOG_PAGE_MAX_BYTES`). */
const ANSWER_BUDGET_BYTES = 1_048_576;

/** Named in the failure messages below, so a failing ceiling says where to change it. */
const THIS_FILE = 'packages/core/mailbox/tests/unit/delivery/wire-budget.test.ts';

const SENDS = '/v1/ferrets/:ferretId/sends';
const QUEUE = '/v1/ferrets/:ferretId/queue';

const bytesOf = (text: string): number => Buffer.byteLength(text);
const at = (minutes: number): Instant => new Date(Date.UTC(2026, 9, 1, 0, minutes)).toISOString() as Instant;
/** A message body of `length` characters of ordinary prose. */
const prose = (length: number): string => 'some words here. '.repeat(Math.ceil(length / 17)).slice(0, length);

const send = (n: number, length: number): SendRecord => ({
  v: 1,
  sendId: `send-${String(n).padStart(5, '0')}`,
  acceptedAt: at(n),
  acceptedTurn: 1,
  path: 'direct',
  message: prose(length),
  attachmentIds: [],
  fate: 'delivered',
});

const queued = (n: number, length: number): QueuedMessage => ({
  v: 1,
  id: `m${String(n).padStart(5, '0')}`,
  sender: 'human',
  text: prose(length),
  attachmentIds: [],
  enqueuedAt: at(n),
  state: 'read',
  stateAt: at(n),
  revision: 1,
});

/** The routes over a session whose ledger and queue are these rows: the answers are the real route's. */
const routesOver = (sends: readonly SendRecord[], messages: readonly QueuedMessage[]) =>
  sessionSendRoutes({ sends: async () => sends, queue: async () => messages } as unknown as SessionSendSubsystem);

/** The JSON text the route answers, which is what the socket carries. */
const answer = async (
  routes: ReturnType<typeof routesOver>,
  path: string,
  query: Record<string, string> = {},
): Promise<string> => {
  const route = routes.find(each => each.method === 'GET' && each.path === path);
  if (route === undefined) throw new Error(`no route ${path}`);
  return (await route.handle(callOf({ params: { ferretId: 'f1' }, query }))).body;
};

/** A long-lived lead: thousands of rows, ordinary messages of a few KiB. */
const ORDINARY = { rows: 3_000, length: 3_000 };
/**
 * The same ledger when its messages are big pastes (a log, a file), 60 KiB each. Only one page is ever served, so the
 * fixture holds just over a page and a half (DEFAULT_SEND_PAGE is 100): enough to prove the page is cut by rows, not bytes,
 * without building hundreds of MiB of rows on a shared runner.
 */
const PASTED = { rows: 150, length: 60 * 1_024 };

/**
 * Answers that have NO byte bound today, each measured on the fixture named. An entry stays only while its answer is
 * over {@link ANSWER_BUDGET_BYTES} on that fixture (a byte bound that lands makes the test below ask for the entry to
 * go), and `ceiling` is the size measured when it was written: the answer may not grow past it unnoticed.
 */
const KNOWN_UNBOUNDED = [
  {
    answer: 'GET /v1/ferrets/:ferretId/sends',
    path: SENDS,
    why: 'a page is DEFAULT_SEND_PAGE rows whatever their size, so pasted messages make one page many MiB',
    fixture: PASTED,
    ceiling: 6_159_437,
  },
  {
    answer: 'GET /v1/ferrets/:ferretId/queue',
    path: QUEUE,
    why: 'a page is DEFAULT_SEND_PAGE messages whatever their size, so pasted messages make one page many MiB',
    fixture: PASTED,
    ceiling: 6_161_364,
  },
] as const;

describe('the send ledger and the queue of a long-lived lead', () => {
  const ledger = Array.from({ length: ORDINARY.rows }, (_, n) => send(n, ORDINARY.length));
  const queue = Array.from({ length: ORDINARY.rows }, (_, n) => queued(n, ORDINARY.length));

  test('the first page of the send ledger is the page asked for, and stays inside the budget', async () => {
    // Act
    const body = await answer(routesOver(ledger, queue), SENDS);

    // Assert
    expect(JSON.parse(body).sends).toHaveLength(DEFAULT_SEND_PAGE);
    expect(bytesOf(body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });

  test('the first page of the queue is bounded the same way', async () => {
    // Act
    const body = await answer(routesOver(ledger, queue), QUEUE);

    // Assert
    expect(JSON.parse(body).messages.length).toBeGreaterThanOrEqual(DEFAULT_SEND_PAGE);
    expect(bytesOf(body)).toBeLessThanOrEqual(ANSWER_BUDGET_BYTES);
  });
});

describe('what no byte bound cuts yet', () => {
  for (const entry of KNOWN_UNBOUNDED) {
    test(`${entry.answer}: ${entry.why}`, async () => {
      // Arrange
      const ledger = Array.from({ length: entry.fixture.rows }, (_, n) => send(n, entry.fixture.length));
      const queue = Array.from({ length: entry.fixture.rows }, (_, n) => queued(n, entry.fixture.length));

      // Act
      const measured = bytesOf(await answer(routesOver(ledger, queue), entry.path));

      // Assert — the entry is honest (really over the budget) and has not grown past what was recorded. When a byte
      // bound lands, the first fails: delete the entry and assert the budget above instead.
      expect(
        measured,
        `${entry.answer} is no longer over the ${String(ANSWER_BUDGET_BYTES)} byte budget on this fixture (${String(measured)} bytes): if a byte bound landed, delete its KNOWN_UNBOUNDED entry in ${THIS_FILE} and assert the budget in the describe above`,
      ).toBeGreaterThan(ANSWER_BUDGET_BYTES);
      expect(
        measured,
        `${entry.answer} grew to ${String(measured)} bytes (ceiling ${String(entry.ceiling)}): if intended, re-measure and update the ceiling in ${THIS_FILE}; better, bound the answer`,
      ).toBeLessThanOrEqual(entry.ceiling);
    });
  }
});
