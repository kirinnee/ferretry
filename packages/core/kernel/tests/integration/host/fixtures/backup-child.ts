/**
 * A child process for the kill tests: runs the copy before a start, or the put-back, on a real home with a disk that stops
 * (and says so) after a given number of changes, so the test can end this process by its pid at that exact point.
 * Usage: bun backup-child.ts <copy|put-back> <home> <pause-after> <build-time>
 */
import { nodeCopyDisk } from '../../../../host/adapters/copy-disk.ts';
import { copyBeforeStart } from '../../../../host/backup/before-start.ts';
import { putBackBeforeStart } from '../../../../host/backup/put-back.ts';
import type { CopyDisk } from '../../../../host/backup/disk.ts';

const [mode, home, pauseAfter, buildTime] = process.argv.slice(2) as [string, string, string, string];
const real = nodeCopyDisk();
let changes = 0;
const gate = async (): Promise<void> => {
  changes += 1;
  if (changes > Number(pauseAfter)) {
    console.log('paused');
    await new Promise<void>(() => setInterval(() => {}, 1000));
  }
};
const disk: CopyDisk = {
  ...real,
  copyFile: async (from, to, mode2) => (await gate(), await real.copyFile(from, to, mode2)),
  rename: async (from, to) => (await gate(), await real.rename(from, to)),
};
const build = { version: '5.0.0', buildTime: Number(buildTime), forms: `forms-${buildTime}` };
const skips = [{ place: 'state/logins/credentials', why: 'private' as const }];
if (mode === 'copy') {
  await copyBeforeStart({ home, build, skips, nowMs: Date.UTC(2026, 11, 24, 15, 30, 0), disk });
} else {
  await putBackBeforeStart({
    home,
    build,
    skips,
    formats: [],
    configs: [],
    binary: 'fy',
    nowMs: Date.UTC(2026, 11, 24, 15, 40, 0),
    disk,
  });
}
console.log('finished');
