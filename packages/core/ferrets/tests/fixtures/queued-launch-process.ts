// A daemon lifecycle in a separate process, with its real service and Runtimes' real LaunchGate. Only the harness,
// runner and publication reader are stand-ins. The queue and record survive on disk; no gate instance survives.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_ORIGIN, FerretRecordSchema, type StartDecideInput } from '../../contract/index.ts';
import { QueuedStartSchema } from '../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../contract/testing/index.ts';
import { StartLine } from '../../daemon/lib/ferrets/start-line.ts';
import { LaunchGate } from '../../../../plugins/runtimes/daemon/lib/launch-gate.ts';
import { PackFerrets } from '../../../../plugins/packs/daemon/adapters/ferrets.ts';
import { startDecision } from '../../../../plugins/packs/daemon/lib/hooks.ts';
import { additivesFixture } from '../unit/daemon/ferrets/additives-fixture.ts';

const [directory, action, harness = 'claude-code', scenario] = process.argv.slice(2);
if (directory === undefined || action === undefined) throw new Error('missing lifecycle arguments');
const id = ferretId('waiting-helper');
const f = additivesFixture({ state: 'working' });
const packs = new PackFerrets(() => f.api);
let decides = 0;
let reads = 0;
let refused = false;
let checked: Pick<StartDecideInput, 'harness' | 'runtime' | 'login'> | undefined;
const restoring =
  action === 'release' || action === 'refuse' || action === 'different-child' || action === 'rename-during-release';
const rename = { from: 'work', to: 'renamed', fromWrapper: '/before', toWrapper: '/after' };
if (scenario !== undefined) {
  f.ports.defaultRuntime = async () => (restoring ? 'new-default' : 'old-default');
  f.ports.runtimeStart = async runtime => ({
    ok: true,
    harness: scenario === 'binding' && restoring ? 'codex' : harness,
    login: scenario === 'binding' && restoring ? 'new-login' : 'old-login',
    ...(scenario === 'identity' && restoring
      ? { runtime: 'replacement-id' }
      : (scenario === 'alias' || scenario === 'identity') && runtime === 'work'
        ? { runtime: restoring ? 'new-id' : 'stable-id' }
        : {}),
  });
}
const gate = new LaunchGate({
  source: {
    facts: async () => {
      reads += 1;
      if (refused && harness === 'claude-code') throw new Error('unreadable publication');
      return {
        kind: harness === 'claude-code' ? 'claude' : 'codex',
        compactAt: 300_000,
        windows: { defaultModel: 'm', models: [{ id: 'm', context: refused ? 128_000 : 1_000_000 }] },
      };
    },
  },
});
f.ports.newId = () => id;
f.ports.newName = () => 'waiting-helper';
f.ports.harnessKeys = () => [harness];
f.ports.stateHomeHolding = async () => undefined;
f.ports.machineHold = () => ({ reason: 'memory', holdStarts: true, shedOptional: true });
f.ports.decide = async (input: StartDecideInput) => {
  decides += 1;
  checked = { harness: input.harness, runtime: input.runtime, login: input.login };
  const decision = await gate.decide(input);
  if (!decision.allow) return decision;
  if (input.fast === true && (scenario === 'queued-notice' || (scenario === 'restored-notice' && restoring)))
    return {
      allow: false,
      code: 'fast_unverified',
      reason: restoring
        ? 'fast mode could not be verified after restart'
        : 'fast mode could not be verified before queueing',
    };
  if (action === 'rename-during-release' && (await f.service.repointRuntime(rename)) !== 1)
    throw new Error('the queued record was not repointed');
  return startDecision(await packs.parent('fern', input.ferret), {
    maxDepth: 2,
    interactiveChildren: 1,
    autoChildren: 1,
  });
};
f.ports.launchParts = () => [gate.parts];
const queueFile = join(directory, 'start-queue.json');
const recordFile = join(directory, 'ferret.json');
f.ports.save = async record => {
  if (record.id === id) await writeFile(recordFile, JSON.stringify(record));
};
const line = new StartLine({
  save: async (_id, queued) => await writeFile(queueFile, JSON.stringify({ format: 1, ...queued })),
  read: async () => {
    try {
      const { format, ...queued } = JSON.parse(await readFile(queueFile, 'utf8'));
      if (format !== 1) throw new Error('unexpected queue format');
      return QueuedStartSchema.parse(queued);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  },
  remove: async () => await rm(queueFile, { force: true }),
  show: (ferret, waiting) => f.registry.putQueued(ferret, waiting),
  now: () => T0,
});
f.service.bindStartLine(line);
if (restoring) {
  f.registry.put(FerretRecordSchema.parse(JSON.parse(await readFile(recordFile, 'utf8'))));
  await line.rebuild([id]);
} else {
  const queued = await f.service.start(
    {
      folder: '/work',
      ...(scenario === 'default' ? {} : scenario === undefined ? { harness, runtime: 'work' } : { runtime: 'work' }),
      by: 'ferret',
      parent: ferretId('fern'),
      options: {
        model: 'm',
        compactAt: 200_000,
        ...(scenario === 'queued-notice' || scenario === 'restored-notice' ? { fast: true } : {}),
      },
    },
    AGENT_ORIGIN,
  );
  if (!queued.ok) throw new Error(queued.error.reason);
}
if (action === 'different-child') {
  const parent = f.registry.get(ferretId('fern'))!;
  f.registry.put({ ...parent, id: ferretId('another-child'), parent: parent.id, role: 'helper', state: 'starting' });
}
refused = action === 'refuse';
if ((action === 'same-process-rename' || action === 'queue-rename') && (await f.service.repointRuntime(rename)) !== 1)
  throw new Error('the queued record was not repointed');
const result = action === 'queue' || action === 'queue-rename' ? undefined : await f.service.releaseQueued(id);
console.log(
  JSON.stringify({
    pid: process.pid,
    decides,
    reads,
    starts: f.runner.starts,
    checked,
    identity:
      f.harness.launched[0] === undefined
        ? undefined
        : {
            harness: f.harness.launched[0].harness,
            runtime: f.harness.launched[0].runtime,
            login: f.harness.launched[0].login,
          },
    parts: f.harness.launched[0]?.parts ?? [],
    fast: f.harness.launched[0]?.options?.fast,
    notice: (await f.service.get(id))?.notice,
    state: f.registry.get(id)?.state,
    result: result?.result,
    queue: line.size(),
    history: f.history,
  }),
);
