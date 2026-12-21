import { describe, it } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { ApiRequest, CallContext, FerretId } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import should from 'should';
import { registryVerbs } from '../../../cli/lib/registry-run.ts';
import { registryRunRoutes } from '../../../daemon/features/registry-run/routes.ts';
import type { RegistryRunService } from '../../../daemon/features/registry-run/lib/service.ts';

/** The two routes and the two verbs of `fy account run` (W3-3a), driven with Gate's standings and a fake client. */

const requestOf = (body: unknown): ApiRequest => ({
  method: 'POST',
  path: '/',
  query: new Map(),
  headers: new Map(),
  arrival: testArrival(owner()),
  text: async () => JSON.stringify(body),
});
const contextOf = (standing: ReturnType<typeof ownerStanding>, body: unknown): CallContext =>
  ({ request: requestOf(body), params: new Map(), ...standing }) as CallContext;

const fake = {
  run: async (ferret: string, request: { tool: string }) => ({ status: 'refused', why: `${ferret} ${request.tool}` }),
  credential: async (nonce: string) =>
    nonce === 'nonce-nonce-nonce-nonce' ? { ServerURL: 'ghcr.io', Username: '<token>', Secret: 'S' } : undefined,
} as unknown as RegistryRunService;
const [run, credential] = registryRunRoutes(fake);

describe('registry routes', () => {
  it('should run for a ferret and refuse anyone else', async () => {
    const answer = await run?.handle(contextOf(ferretStanding('F1' as FerretId), { tool: 'npm', args: ['publish'] }));
    should(JSON.parse(String(answer?.body))).eql({ status: 'refused', why: 'F1 npm' });
    await run?.handle(contextOf(ownerStanding(), { tool: 'npm', args: [] })).then(
      () => should.fail(undefined, undefined, 'the owner has no ferret'),
      (error: Error & { status?: number }) => should(error.status).equal(403),
    );
  });

  it('should answer the helper for a live nonce and refuse any other', async () => {
    const ok = await credential?.handle(
      contextOf(ownerStanding(), { nonce: 'nonce-nonce-nonce-nonce', serverUrl: 'ghcr.io' }),
    );
    should(JSON.parse(String(ok?.body))).eql({ ServerURL: 'ghcr.io', Username: '<token>', Secret: 'S' });
    await credential
      ?.handle(contextOf(ownerStanding(), { nonce: 'other-other-other-other', serverUrl: 'ghcr.io' }))
      .then(
        () => should.fail(undefined, undefined, 'no nonce, no credential'),
        (error: Error & { status?: number }) => should(error.status).equal(403),
      );
  });
});

function verbs(answers: unknown, env: Record<string, string> = {}, stdin = 'https://ghcr.io/v2/') {
  const out: string[] = [];
  const err: string[] = [];
  const calls: unknown[] = [];
  const handlers = registryVerbs({
    client: {
      call: async (route: string, init: unknown) => {
        calls.push([route, init]);
        if (answers instanceof Error) throw answers;
        return answers;
      },
    },
    io: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
    env,
    readText: async () => stdin,
  } as never);
  return { handlers, out, err, calls };
}
const say = (words: string[]) => ({ args: [], options: {}, words });

describe('fy account run', () => {
  it('should send the tool, registry and the words after --, and print the masked output with the exit code', async () => {
    const { handlers, out, err, calls } = verbs({
      status: 'ran',
      outcome: 'exited',
      exitCode: 2,
      stdout: 'o',
      stderr: 'e',
      truncated: false,
      account: 'a',
    });
    should(await handlers['account run']?.(say(['npm', '--registry', 'ghcr.io', '--', 'publish', '--tag', 'x']))).equal(
      2,
    );
    should(calls).eql([
      ['POST /v1/account-run', { body: { tool: 'npm', registry: 'ghcr.io', args: ['publish', '--tag', 'x'] } }],
    ]);
    should([out, err]).eql([['o'], ['e']]);
  });

  it('should fail with a usage line for a bad tool or a registry flag with no value', async () => {
    const { handlers, err } = verbs({});
    should(await handlers['account run']?.(say(['pip', '--', 'x']))).equal(2);
    should(await handlers['account run']?.(say(['npm', '--registry']))).equal(2);
    should(err).have.length(2);
  });

  it('should print the reason for a refusal or a wait and a failure for a timeout, and survive a daemon that did not answer', async () => {
    const refused = verbs({ status: 'refused', why: 'Never' });
    should(await refused.handlers['account run']?.(say(['npm']))).equal(1);
    should(refused.err).eql(['Never\n']);
    const waiting = verbs({ status: 'waiting', request: 'ask1', why: 'wait' });
    should(await waiting.handlers['account run']?.(say(['docker', '--', 'push']))).equal(1);
    should(waiting.err[0]).containEql('ask1');
    const timeout = verbs({
      status: 'ran',
      outcome: 'timeout',
      stdout: '',
      stderr: '',
      truncated: false,
      account: 'a',
    });
    should(await timeout.handlers['account run']?.({ args: ['npm'], options: {} })).equal(1);
    const down = verbs(new Error('no daemon'));
    should(await down.handlers['account run']?.(say(['npm']))).equal(1);
    const oddly = verbs(Promise.reject);
    should(await oddly.handlers['account run']?.(say(['npm']))).equal(1);
  });
});

describe('fy account registry-credential', () => {
  const nonce = { FY_REGISTRY_NONCE: 'nonce-nonce-nonce-nonce' };

  it("should print docker's credential JSON for the daemon's answer", async () => {
    const { handlers, out, calls } = verbs({ ServerURL: 's', Username: '<token>', Secret: 'S' }, nonce);
    should(await handlers['account registry-credential']?.(say([]))).equal(0);
    should(out).eql([`${JSON.stringify({ ServerURL: 's', Username: '<token>', Secret: 'S' })}\n`]);
    should(calls).eql([
      [
        'POST /v1/account-run/credential',
        { body: { nonce: 'nonce-nonce-nonce-nonce', serverUrl: 'https://ghcr.io/v2/' } },
      ],
    ]);
  });

  it('should print nothing and fail with no nonce, no server, a refusal or a bad answer', async () => {
    for (const rig of [
      verbs({}, {}),
      verbs({}, nonce, ''),
      verbs(new Error('403'), nonce),
      verbs({ nope: 1 }, nonce),
    ]) {
      should(await rig.handlers['account registry-credential']?.(say([]))).equal(1);
      should(rig.out).eql([]);
    }
  });
});
