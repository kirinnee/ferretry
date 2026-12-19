/**
 * A stand-in for a test process: starts one real `fyd` the way every test does (`testDaemon`), writes the daemon's pid to
 * `argv[3]`, then waits forever. The test that runs this kills it with SIGKILL, so no teardown ever runs.
 */
import { writeFileSync } from 'node:fs';
import { testDaemon } from '../../../../testing/test-daemon.ts';

const [, , home, pidFile] = process.argv as [string, string, string, string];
const launch = testDaemon(`${import.meta.dir}/../../../../host/fyd.ts`);
const child = Bun.spawn({
  cmd: [...launch.cmd],
  env: {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    FY_HOME: `${home}/fy-home`,
    FY_PORT: '0',
    FY_MODEL_CATALOG: 'off',
    FY_LOCAL_MODELS: 'off',
    FY_RELAY_DIRECTORY_ORIGIN: 'off',
    FY_UPDATE_CHECK: 'off',
    ...launch.env,
  },
  stdin: 'ignore',
  stdout: 'ignore',
  stderr: 'ignore',
});
writeFileSync(pidFile, String(child.pid));
await new Promise(() => undefined);
