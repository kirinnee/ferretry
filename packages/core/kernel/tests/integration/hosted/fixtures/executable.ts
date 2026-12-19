import type { BuildHash, ProcessInstance } from '../../../../contract/bus/index.ts';
import type { PluginId } from '../../../../contract/ids.ts';
import { stdioLink } from '../../../../bus/index.ts';
import { systemClock } from '../../../../host/adapters/clock.ts';
import { nodeHostedSpawn } from '../../../../host/hosted/adapters/spawn.ts';
import { runHostedChild } from '../../../../host/hosted/lib/child.ts';
import { hostedKindForWord } from '../../../../host/hosted/lib/kinds.ts';
import { HOSTED_ENVIRONMENT, planLaunch } from '../../../../host/hosted/lib/launch.ts';
import { HostedSupervisor } from '../../../../host/hosted/lib/supervisor.ts';

// The integration test compiles two working executables with different bytes and the SAME hello build claim.
declare const FIXTURE_BUILD: string;
const kind = hostedKindForWord('tails')!;
if (process.argv[2] === 'tails') {
  process.stderr.write(`fixture ${FIXTURE_BUILD}\n`);
  process.exit(
    await runHostedChild({
      identity: process.env[HOSTED_ENVIRONMENT],
      link: stdioLink(process.stdin, process.stdout),
      clock: systemClock(),
      say: line => process.stderr.write(`${line}\n`),
    }),
  );
}

const subject = new HostedSupervisor({
  kind,
  owner: 'claude-code' as PluginId,
  instance: 'main' as ProcessInstance,
  build: 'b'.repeat(64) as BuildHash,
  clock: systemClock(),
  spawn: nodeHostedSpawn(),
  planFor: async launched =>
    planLaunch({
      kind,
      launched,
      executable: [process.argv[3]!],
      product: 'fixture',
      platform: process.platform,
      userManager: false,
      environment: {},
    }),
  declaration: () => ({}),
});

try {
  await subject.start();
  // Admission is asynchronous. Wait for its outcome with a deadline that names what did not arrive.
  const deadline = Date.now() + 10_000;
  while (subject.status().state === 'starting' && Date.now() < deadline)
    await new Promise(resolve => setImmediate(resolve));
  if (subject.status().state === 'starting') throw new Error('fixture never finished admission');
  process.stdout.write(JSON.stringify(subject.status()));
} finally {
  await subject.stop();
}
