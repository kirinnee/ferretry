/**
 * The world of `config-real-schema-boot.test.ts` (unit: a small text, every answer checked) and of
 * `tests/perf/host/config-real-schema-boot.test.ts` (perf: the text at the size cap, the boot timed). It reads no
 * clock: what is measured is the caller's, handed in as `timed`.
 */
import { rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { expect } from 'bun:test';
import { AdmissionPort } from '../../../contract/bound.ts';
import { MAX_CONFIG_ISSUES } from '../../../host/config/check.ts';
import { bootHost, type HostConfig, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { fixedClock } from '../../../testing/clock.ts';
import type { DeclaredKind } from '../host-config/real-schemas.ts';
import { recordingAdmission } from './fixtures.ts';
import { noWorkers } from './no-workers.ts';

/** What a boot cost as the caller measures it, in ms; the unit tier measures nothing (the cost is 0). */
export type Timed = <T>(act: () => Promise<T>) => Promise<{ readonly ms: number; readonly value: T }>;

/** The unit tier's measure: nothing is timed. */
export const UNTIMED: Timed = async act => ({ ms: 0, value: await act() });

const base = { version: '5.0.0', api: 5, kinds: [] } as const;
const gate = definePlugin({ ...base, id: 'gate', title: 'Gate', core: true, provides: { admission: AdmissionPort } });

const roots: string[] = [];
const hosts: RunningHost[] = [];

/** Stops every host and removes every home this file's tests made: the tests' `afterEach`. */
export async function cleanup(): Promise<void> {
  for (const host of hosts.splice(0)) await host.stop();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}

let claimed: Promise<string> | undefined;

/**
 * A home claimed by a first boot (an unclaimed home that is not empty is refused): the boot happens once for the whole
 * file, in a folder of its own, and each home is a copy of it, so no test pays for a claiming boot.
 */
async function claimedHome(): Promise<string> {
  claimed ??= (async () => {
    const root = await mkdtemp(`${tmpdir()}/config-real-schema-template-`);
    // Kept for the whole file (the tests' `cleanup` runs after each one) and removed when the process ends.
    process.on('exit', () => rmSync(root, { recursive: true, force: true }));
    const at = `${root}/home`;
    await bootOnly(at);
    for (const host of hosts.splice(0)) await host.stop();
    return at;
  })();
  const template = await claimed;
  const root = await mkdtemp(`${tmpdir()}/config-real-schema-`);
  roots.push(root);
  await cp(template, `${root}/home`, { recursive: true });
  return `${root}/home`;
}

/** A claimed home holding `text` as the file. */
async function homeWith(kind: DeclaredKind, text: string): Promise<string> {
  const at = await claimedHome();
  const file = `${at}/config/${kind.path}`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return at;
}

/** A boot with no plugin but the gate: what claims a home. */
const bootOnly = async (at: string): Promise<void> => void (await boot(at));

/** Boots `at` with one plugin that declares `kind`'s real definition, as that kind's own plugin does. */
async function boot(at: string, kind?: DeclaredKind) {
  let service: HostConfig | undefined;
  const real = realAdapters(at, () => {}, { binary: 'fy' });
  const holder =
    kind === undefined
      ? undefined
      : definePlugin({
          ...base,
          id: kind.plugin,
          title: kind.plugin,
          core: false,
          data: { config: [kind.def] },
        });
  const outcome = await bootHost({
    home: at,
    version: '5.0.0',
    adapters: {
      ...real,
      workers: noWorkers,
      clock: fixedClock(),
      homeLock: async () => ({ release: async () => {} }),
      config: (declarations, judge) => {
        service = real.config(declarations, judge);
        return service;
      },
    },
    implementations: [
      implementDaemon(gate, { build: () => ({ provides: { admission: recordingAdmission() } }) }),
      ...(holder === undefined ? [] : [implementDaemon(holder, { build: () => ({}) })]),
    ],
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  hosts.push(outcome.host);
  if (service === undefined) throw new Error('the fixture was not built');
  return service;
}

/** The answer a boot of a real kind with its hostile text must give: refused with its problems capped, or read (in effect, or waiting for the owner). */
function checkAnswer(service: HostConfig, kind: DeclaredKind): void {
  const status = service.status?.();
  const file = status?.files.find(entry => entry.path === kind.path);
  const issues = (status?.issues ?? []).filter(issue => issue.path === kind.path);
  if (file?.state === 'ok' || file?.state === 'pending') expect(issues).toEqual([]);
  else {
    expect(file?.state).toBe('invalid');
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.length).toBeLessThanOrEqual(MAX_CONFIG_ISSUES + 1);
  }
}

/**
 * Writes `text` as `kind`'s file, boots, and checks the answer; returns what the boot cost as `timed` measured it.
 * Refused with its problems capped — or, for a kind whose schema takes any value there (a settings file), read.
 */
export async function bootsCapped(kind: DeclaredKind, text: string, timed: Timed): Promise<number> {
  const at = await homeWith(kind, text);
  const { ms, value: service } = await timed(() => boot(at, kind));
  checkAnswer(service, kind);
  return ms;
}

/**
 * `bootsCapped`, `calls` times over ONE claimed home that holds `text`: each call is a whole boot of a fresh host (stopped
 * between them), so each is the cold read of the same file (the calls of a shape measure within about 20 % of each
 * other). Returns what each boot cost as `timed` measured it, in order. One claimed home, because claiming one (a
 * first boot) costs more than the read being measured and is not what is timed.
 */
export async function bootsCappedCalls(
  kind: DeclaredKind,
  text: string,
  calls: number,
  timed: Timed,
): Promise<readonly number[]> {
  const at = await homeWith(kind, text);
  const durations: number[] = [];
  for (let call = 0; call < calls; call += 1) {
    const { ms, value: service } = await timed(() => boot(at, kind));
    checkAnswer(service, kind);
    durations.push(ms);
    for (const host of hosts.splice(0)) await host.stop();
  }
  return durations;
}
