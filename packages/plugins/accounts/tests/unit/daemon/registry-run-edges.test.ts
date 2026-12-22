import { describe, it } from 'bun:test';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { ApiRequest, CallContext, FerretId } from '@ferretry/kernel/contract';
import { owner, testArrival } from '@ferretry/kernel/testing';
import should from 'should';
import { registryVerbs } from '../../../cli/lib/registry-run.ts';
import {
  DEFAULT_REGISTRY_RUN_MS,
  MAX_REGISTRY_RUN_MS,
  RegistryRunRequestSchema,
} from '../../../contract/registry-run.ts';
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
} as unknown as RegistryRunService;
const [run] = registryRunRoutes(fake);

describe('registry routes', () => {
  it('should run for a ferret and refuse anyone else', async () => {
    const answer = await run?.handle(contextOf(ferretStanding('F1' as FerretId), { tool: 'npm', args: ['publish'] }));
    should(JSON.parse(String(answer?.body))).eql({ status: 'refused', why: 'F1 npm' });
    await run?.handle(contextOf(ownerStanding(), { tool: 'npm', args: [] })).then(
      () => should.fail(undefined, undefined, 'the owner has no ferret'),
      (error: Error & { status?: number }) => should(error.status).equal(403),
    );
  });

  it('has no credential-delivery route', () => {
    should(registryRunRoutes(fake).map(route => route.path)).eql(['/v1/account-run']);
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
  it('should refuse an unknown fy option before contacting the daemon', async () => {
    const v = verbs({});
    should(
      await v.handlers['account run']?.({
        ...say(['npm', '--zz-unknown', '--', 'whoami']),
        options: { 'zz-unknown': true },
      }),
    ).equal(2);
    should(v.err.join('')).containEql('--zz-unknown');
    should(v.calls).eql([]);
  });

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
      [
        'POST /v1/account-run',
        { body: { tool: 'npm', registry: 'ghcr.io', args: ['publish', '--tag', 'x'] }, timeoutMs: 130_000 },
      ],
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

describe('the time a run has, and how long the CLI waits for it', () => {
  const ran = (outcome: 'exited' | 'timeout') => ({
    status: 'ran',
    outcome,
    ...(outcome === 'exited' ? { exitCode: 0 } : {}),
    stdout: '',
    stderr: '',
    truncated: false,
    account: 'a',
  });
  it('should wait 10 s longer than the run it asked for, for npm AND docker (never the CLI’s own 60 s)', async () => {
    for (const [tool, runMs] of [
      ['npm', 120_000],
      ['docker', 240_000],
    ] as const) {
      const v = verbs(ran('exited'));
      await v.handlers['account run']?.(say([tool, '--', 'x']));
      const asked = (v.calls[0] as [string, { timeoutMs: number }])[1].timeoutMs;
      should(asked).equal(runMs + 10_000);
      should(asked).be.above(runMs);
      should(asked).be.above(60_000);
      should(DEFAULT_REGISTRY_RUN_MS[tool]).equal(runMs);
    }
  });
  it('should say, in words, that a run stopped for its time stopped after N minutes and may be incomplete', async () => {
    const docker = verbs(ran('timeout'));
    should(await docker.handlers['account run']?.(say(['docker', '--', 'push', 'ghcr.io/a/b']))).equal(1);
    should(docker.err.join('')).equal('The run was stopped after 4 minutes. The push or pull may be incomplete.\n');
    const npm = verbs(ran('timeout'));
    await npm.handlers['account run']?.(say(['npm', '--', 'publish']));
    should(npm.err.join('')).containEql('stopped after 2 minutes');
    const quiet = verbs(ran('exited'));
    await quiet.handlers['account run']?.(say(['docker', '--', 'pull', 'x']));
    should(quiet.err).eql([]);
  });
  it('should refuse a timeoutMs over the one cap, and accept the cap itself', () => {
    const body = { tool: 'docker', args: ['pull', 'a/b'] };
    should(RegistryRunRequestSchema.safeParse({ ...body, timeoutMs: MAX_REGISTRY_RUN_MS }).success).equal(true);
    should(RegistryRunRequestSchema.safeParse({ ...body, timeoutMs: MAX_REGISTRY_RUN_MS + 1 }).success).equal(false);
    should(RegistryRunRequestSchema.safeParse({ ...body, timeoutMs: 600_000 }).success).equal(false);
    should(MAX_REGISTRY_RUN_MS).equal(240_000);
    // Under the loopback listener's idle limit (255 s), with room for the channel's 5 s.
    should(MAX_REGISTRY_RUN_MS + 5_000).be.below(255_000);
  });
});

it('exposes no credential-retrieval verb', () => {
  should(Object.keys(verbs({}).handlers)).eql(['account run']);
});
