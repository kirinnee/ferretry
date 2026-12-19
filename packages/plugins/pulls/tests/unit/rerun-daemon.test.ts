import { describe, expect, test } from 'bun:test';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { GitAccountsApi } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { NO_SECRET_FIELDS, POST_CODES, PULLS_CODES, RERUN_CODES } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';
import type { GithubClient, WriteOutcome } from '../../daemon/adapters/github/client.ts';
import { sendRerun } from '../../daemon/features/rerun/send.ts';
import { FakeGithub } from '../fixtures/fake-github/index.ts';

const P1 = '11111111-1111-4111-8111-111111111111';
const project = (): ProjectInfo =>
  ({
    id: P1,
    path: '/work/demo',
    name: 'demo',
    accounts: ['github-4242'],
    repos: [{ path: '.', remote: 'https://github.com/octo/demo', provider: 'github' }],
  }) as ProjectInfo;

const ID = 'req-aaaaaaaaaaaaaaaa';
const RERUN_PATH = '/repos/octo/demo/actions/runs/55/rerun-failed-jobs';
const URL_PATH = `/v1/pulls/${P1}/octo~demo/runs/55/rerun`;

type Reply = { status: number; body?: unknown };

async function boot(options: { reply?: () => Reply; gate?: FakeGate | null; brokenAudit?: boolean } = {}) {
  const github = new FakeGithub();
  const gate = options.gate === undefined ? new FakeGate() : options.gate;
  const reply = options.reply ?? (() => ({ status: 201, body: {} }));
  github.on('POST', RERUN_PATH, () => reply());
  let standing: CallStanding = ownerStanding();
  const host = await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(() => standing),
    fakes: {
      gitAccounts: {
        ...github.accounts,
        run: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
        recordKeys: async () => undefined,
      } as Partial<GitAccountsApi>,
      projects: { list: async () => [project()], find: async (id: string) => (id === P1 ? project() : undefined) },
    },
    ...(gate === null ? {} : { uses: { gate } }),
  });
  const send = async (path = URL_PATH, headers: Record<string, string> = {}, body: object = {}) =>
    await host.request('POST', path, { body, headers: { 'x-fy-request-id': ID, ...headers } });
  const sent = () => github.seen.filter(call => call.method === 'POST' && call.path === RERUN_PATH);
  return {
    host,
    github,
    gate,
    send,
    sent,
    as: (next: CallStanding) => {
      standing = next;
    },
  };
}

const lines = (w: { gate: FakeGate | null }, event: string) =>
  (w.gate?.audits ?? []).filter(line => (line.event as string) === event);

describe('POST …/runs/:runId/rerun', () => {
  test('re-runs the failed jobs through GitHub as the repository account, and says what GitHub said', async () => {
    const w = await boot();
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(answer.json()).toEqual({ kind: 'sent', replayed: false });
    expect(w.sent()).toHaveLength(1);
    expect(w.sent()[0]?.account).toBe('github-4242');
    expect(Object.keys(answer.json() as object).some(key => NO_SECRET_FIELDS.test(key))).toBe(false);
  });

  test('the same request id re-runs once; a repeat is the first answer again', async () => {
    const w = await boot();
    const first = await w.send();
    const again = await w.send();
    expect(again.status).toBe(200);
    expect(again.json()).toEqual({ ...(first.json() as object), replayed: true });
    expect(w.sent()).toHaveLength(1);
    expect(lines(w, 'pulls.rerun.sent')).toHaveLength(1);
  });

  test('a ferret is refused owner_only: it re-runs through its own gh', async () => {
    const w = await boot();
    w.as(ferretStanding('lead' as never));
    const answer = await w.send();
    expect(answer.status).toBe(403);
    expect(answer.json()).toMatchObject({ code: 'owner_only' });
    expect(w.sent()).toEqual([]);
    expect(w.gate?.audits).toHaveLength(0);
  });

  test('the audit says it BEFORE it is sent and again with the outcome: ids only', async () => {
    const w = await boot();
    await w.send();
    expect(w.gate?.audits.map(line => line.event as string)).toEqual(['pulls.rerun.intent', 'pulls.rerun.sent']);
    const intent = lines(w, 'pulls.rerun.intent')[0] as { subject?: string; outcome: string; detail?: object };
    const done = lines(w, 'pulls.rerun.sent')[0] as typeof intent;
    const shared = { repo: 'octo/demo', runId: 55, requestId: ID, account: 'github-4242' };
    expect([intent.subject, intent.outcome, intent.detail]).toEqual([P1, 'succeeded', shared]);
    expect([done.outcome, done.detail]).toEqual(['succeeded', shared]);
  });

  test('nothing is sent when it cannot be recorded', async () => {
    const w = await boot({ gate: null });
    const answer = await w.send();
    expect(answer.status).toBe(503);
    expect(answer.json()).toMatchObject({ code: POST_CODES.notRecorded });
    expect(w.sent()).toEqual([]);
  });

  test('nothing is sent when the intent line cannot be written', async () => {
    const gate = new FakeGate();
    const w = await boot({ gate });
    gate.audit = async () => {
      throw new Error('disk full');
    };
    const answer = await w.send();
    expect(answer.status).toBe(503);
    expect(answer.json()).toMatchObject({ code: POST_CODES.notRecorded });
    expect(w.sent()).toEqual([]);
  });

  test.each([
    [403, { message: 'Workflow is already running' }, 409, RERUN_CODES.alreadyRunning, 'still going'],
    [409, {}, 409, RERUN_CODES.alreadyRunning, 'still going'],
    [403, { message: 'Workflow run is too old to be retried' }, 409, RERUN_CODES.expired, 'too old'],
    [403, { message: 'Resource not accessible by integration' }, 403, PULLS_CODES.denied, 'did not let'],
    [401, {}, 403, PULLS_CODES.denied, 'did not let'],
    [404, {}, 404, PULLS_CODES.notFound, 'does not have'],
    [422, {}, 422, RERUN_CODES.nothingFailed, 'nothing to re-run'],
    [429, {}, 429, PULLS_CODES.paused, 'pause'],
    [418, {}, 502, PULLS_CODES.github, 'error'],
  ])(
    'GitHub says %i: our own sentence, never GitHub’s, and nothing counts as started',
    async (status, body, out, code, phrase) => {
      const w = await boot({
        reply: () => ({ status, body: { ...body, documentation_url: 'https://docs.github.com/secret-words' } }),
      });
      const answer = await w.send();
      expect(answer.status).toBe(out);
      expect(answer.json()).toMatchObject({ code });
      expect(answer.body).toContain(phrase);
      expect(answer.body).not.toContain('secret-words');
      expect(lines(w, 'pulls.rerun.sent').map(line => line.outcome)).toEqual(['refused']);
      expect(answer.json()).not.toHaveProperty('kind', 'sent');
    },
  );

  test('a 2xx that is not GitHub’s 201 is "unknown" (202), never "not started"', async () => {
    const w = await boot({ reply: () => ({ status: 200, body: {} }) });
    const answer = await w.send();
    expect(answer.status).toBe(202);
    expect(answer.json()).toEqual({ kind: 'unknown' });
    expect(lines(w, 'pulls.rerun.sent').map(line => line.outcome)).toEqual(['failed']);
  });

  test('a server error may have started it: "unknown", and the repeat is that same answer', async () => {
    const w = await boot({ reply: () => ({ status: 502, body: {} }) });
    const first = await w.send();
    expect(first.status).toBe(202);
    const again = await w.send();
    expect(again.status).toBe(202);
    expect(w.sent()).toHaveLength(1);
  });

  test('an outcome line that cannot be written is retried and then SAID in the log; the answer still stands', async () => {
    const gate = new FakeGate();
    const w = await boot({ gate });
    const keep = gate.audit.bind(gate);
    let tries = 0;
    gate.audit = async draft => {
      if ((draft.event as string) !== 'pulls.rerun.sent') return await keep(draft);
      tries += 1;
      throw new Error('disk full');
    };
    const answer = await w.send();
    expect(answer.status).toBe(200);
    expect(tries).toBe(3);
    expect(w.sent()).toHaveLength(1);
  });

  test('a refused re-run keeps no receipt: the same id may be sent again', async () => {
    let status = 422;
    const w = await boot({ reply: () => ({ status, body: {} }) });
    expect((await w.send()).status).toBe(422);
    status = 201;
    expect((await w.send()).status).toBe(200);
    expect(w.sent()).toHaveLength(2);
  });

  test('a repository or run the project does not hold, or a bad run id, is refused before any request', async () => {
    const w = await boot();
    const other = await w.send(`/v1/pulls/${P1}/octo~other/runs/55/rerun`, {
      'x-fy-request-id': 'req-bbbbbbbbbbbbbbbb',
    });
    expect(other.status).toBe(404);
    for (const [index, bad] of ['0', '-1', 'abc', '1e3', '9'.repeat(17)].entries()) {
      const answer = await w.send(`/v1/pulls/${P1}/octo~demo/runs/${bad}/rerun`, {
        'x-fy-request-id': `req-bad-${index}-cccccccccccc`,
      });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.status).toBeLessThan(500);
    }
    const extra = await w.send(URL_PATH, { 'x-fy-request-id': 'req-dddddddddddddddd' }, { account: 1 });
    expect(extra.status).toBe(400);
    expect(w.sent()).toEqual([]);
  });
});

describe('a re-run brings the next look forward (P10)', () => {
  const looks = (w: { github: FakeGithub }) =>
    w.github.seen.filter(call => call.path.startsWith('/repos/octo/demo/pulls?state=open')).length;

  test('the repository is looked at right after a re-run, with no wait for the timer', async () => {
    const w = await boot();
    expect(looks(w)).toBe(0);
    expect((await w.send()).status).toBe(200);
    await w.host.runJob('pulls-watch');
    expect(looks(w)).toBe(1);
  });

  test('a refused re-run pokes nothing', async () => {
    const w = await boot({ reply: () => ({ status: 404 }) });
    expect((await w.send()).status).toBe(404);
    expect(looks(w)).toBe(0);
  });
});

describe('sendRerun: a write that did not leave', () => {
  const target = { account: 'github-4242' as never, owner: 'octo', name: 'demo', runId: 55 };
  const via = (outcome: WriteOutcome): Pick<GithubClient, 'write'> => ({ write: async () => outcome });

  test('a pause is the person’s to wait out, and says until when', async () => {
    const answer = await sendRerun(
      via({
        kind: 'unsent',
        failure: { code: PULLS_CODES.paused, message: 'paused to stay inside the rate limit', pausedUntilMs: 5_000 },
      }),
      target,
    );
    expect(answer).toEqual({
      kind: 'refused',
      refusal: {
        status: 429,
        code: PULLS_CODES.paused,
        message: 'paused to stay inside the rate limit',
        pausedUntilMs: 5_000,
      },
    });
  });

  test('a call the seam refused before it left is a refusal, not "unknown"', async () => {
    const answer = await sendRerun(
      via({ kind: 'unsent', failure: { code: PULLS_CODES.refused, message: 'that GitHub call could not be made' } }),
      target,
    );
    expect(answer).toMatchObject({ kind: 'refused', refusal: { status: 502, code: PULLS_CODES.refused } });
  });

  test('a 429 with no pause set is still a pause', async () => {
    const answer = await sendRerun(via({ kind: 'answered', status: 429, body: {}, paused: undefined }), target);
    expect(answer).toMatchObject({ kind: 'refused', refusal: { status: 429, code: PULLS_CODES.paused } });
  });

  test('a call that may have left is "unknown"', async () => {
    expect(await sendRerun(via({ kind: 'unknown' }), target)).toEqual({ kind: 'unknown' });
  });

  test('GitHub’s 201 is a start even when that answer used up the allowance; any other refusal under a pause is the pause', async () => {
    const paused = { code: PULLS_CODES.paused, message: 'paused', pausedUntilMs: 9_000 };
    expect(await sendRerun(via({ kind: 'answered', status: 201, body: {}, paused }), target)).toEqual({
      kind: 'done',
      value: {},
    });
    expect(await sendRerun(via({ kind: 'answered', status: 403, body: {}, paused }), target)).toMatchObject({
      kind: 'refused',
      refusal: { status: 429, code: PULLS_CODES.paused, pausedUntilMs: 9_000 },
    });
  });
});
