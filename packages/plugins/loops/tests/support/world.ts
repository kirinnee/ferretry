import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { deviceStanding, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { LoopRow } from '../../contract/index.ts';
import roundsDaemon from '../../../rounds/daemon/index.ts';
import { loopsDaemon } from '../../daemon/index.ts';
import { memoryDb } from './memory-db.ts';

export { deviceStanding, ownerStanding };

export const UNFILED = 'unfiled';
export const PROJECT = '7b1f6a52-0d4b-4c8e-9a3e-5f2f1d8c9e10';
export const ROUNDS = {
  project: UNFILED,
  title: 'Review rounds',
  goal: 'Each PR reaches READY',
  runtime: 'claude-sonnet',
  brief: 'Review the PR named in the trigger.',
  on: { every: '0 9 * * 1-5' },
  tz: 'America/Los_Angeles',
  budget: { minutes: 30, runsPerDay: 8 },
  stop: { maxRuns: 5, haltAfter: 2 },
  enabled: true,
};

const judge = (input: {
  readonly actor: string;
  readonly standing?: { readonly governance?: { readonly governed?: boolean } };
}) =>
  input.actor === 'owner-tools' && input.standing?.governance?.governed === false
    ? ('apply' as const)
    : ('hold' as const);

export async function world(
  config: Record<string, unknown> = { loops: { rounds: ROUNDS } },
  optionalPorts: Readonly<Record<string, unknown>> = {},
  loopsOn = true,
) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('fy-lead') });
  ferrets.add({ id: ferretId('fy-helper'), parent: ferretId('fy-lead') });
  ferrets.add({ id: ferretId('fy-other') });
  const db = memoryDb();
  // `rounds` (L1) was made by fy-lead; `by-hand` (L2) is the owner's.
  db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('rounds', 'unfiled', 'on', 'fy-lead')");
  db.exec("INSERT INTO loops (slug, project, state, creator) VALUES ('by-hand', 'unfiled', 'off', 'owner')");
  let who = ownerStanding();
  const gate = Object.assign(new StandInAdmission(() => who), { judgeConfigWrite: judge });
  // Both halves are captured as they are built, so a test can call what they contribute through a hook (`board.round-roles`).
  const taken: Record<string, (() => readonly unknown[]) | undefined>[] = [];
  type Daemon = Parameters<typeof testHost>[0]['plugins'][number];
  const capturing = (daemon: Daemon): Daemon =>
    ({
      ...daemon,
      build: (ctx: never) => {
        const half = (daemon.build as (ctx: never) => { hooks?: (typeof taken)[number] })(ctx);
        taken.push(half.hooks ?? {});
        return half;
      },
    }) as Daemon;
  const loops = capturing(loopsDaemon(async () => db));
  // Loops switched on, unless the test asks for the watches alone.
  const plugins = loopsOn ? [loops, capturing(roundsDaemon)] : [loops];
  const host = await testHost({ plugins, gate, fakes: { ferrets }, uses: optionalPorts, config });
  /** What the plugins contribute to a hook, `loops` first. */
  const contribution = (hook: string): readonly unknown[] => taken.flatMap(hooks => hooks[hook]?.() ?? []);
  const as = (standing: typeof who) => {
    who = standing;
  };
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const response = await host.request(method, path, body === undefined ? {} : { body });
    return { status: response.status, json: response.json<T>() };
  };
  const show = async (id = 'L1') => (await call<LoopRow>('GET', `/v1/loops/${id}`)).json;
  return {
    host,
    contribution,
    db,
    as,
    call,
    show,
    lead: ferretStanding(ferretId('fy-lead')),
    helper: ferretStanding(ferretId('fy-helper')),
    other: ferretStanding(ferretId('fy-other')),
  };
}
