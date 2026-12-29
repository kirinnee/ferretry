import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..');
const SEAM = /from\s+'[^']*host\/fs\.ts'/u;

/** Every non-test source file of Terminals that imports the host-fs seam. */
function importers(): readonly string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'tests') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/u.test(entry.name) && SEAM.test(readFileSync(path, 'utf8'))) found.push(relative(ROOT, path));
    }
  };
  walk(ROOT);
  return found.sort();
}

describe('the Terminals host-fs seam', () => {
  test('only the pinned adapters reach it, so a new file that wants raw fs access is noticed', () => {
    // The seam hands free-path readFile/open/readdir to its importers and the banned-globals check cannot see an
    // import of it. A new importer must be added here on purpose, with a reviewer looking at what it reads.
    // job-files.ts reads only a job's own log and exit record (open/readFile/stat on paths the state port handed out);
    // harness-ancestry.ts reads /proc/<pid>/{stat,cmdline} to find the harness an attachment sits under;
    // executable-identity.ts reads /proc/<pid>/{exe,cmdline,cwd} (and stats files) to prove WHICH file an attachment runs.
    expect(importers()).toEqual(
      [
        'daemon/adapters/cgroups/disk-scheduler.ts',
        'daemon/adapters/cgroups/fleet-memory.ts',
        'daemon/adapters/cgroups/host-facts.ts',
        // Lists the runtime folder of ferret-slice drop-ins and reads one slice's own `cgroup.events`; removal is systemctl's.
        'daemon/adapters/cgroups/leftover-slices.ts',
        // Reads one cgroup's `cgroup.procs` and `/proc/<pid>/{stat,comm}` of a pane or of a process under it: who its parent is, when it started, what it runs.
        'daemon/adapters/cgroups/proc-pane-processes.ts',
        'daemon/adapters/cgroups/proc-placements.ts',
        'daemon/adapters/cgroups/service-weights.ts',
        // Reads the memory files of the fleet's and voice's own cgroups, and the machine's `/proc/meminfo`.
        'daemon/adapters/cgroups/voice-room.ts',
        // Reads current/generations/identity/pid/start/exit metadata (at most 256 bytes) and pinned out.jsonl windows
        // (64 KiB) after StatePort checks its generation folder, and opens out.jsonl for writing only to punch a hole.
        'daemon/adapters/held-pipes/files.ts',
        // Reads only numeric `/proc/<pid>/stat`: missing means gone; unreadable or malformed means unknown.
        'daemon/adapters/held-pipes/process-proof.ts',
        // Sends the one signal to the group of a leader it has just proved by pid, start mark and group (the holder is gone).
        'daemon/adapters/held-pipes/service.ts',
        // Opens the agent's input pipe non-blocking (O_NOFOLLOW, a real FIFO only) and writes to it; one writer per daemon.
        'daemon/adapters/held-pipes/writer.ts',
        'daemon/adapters/jobs/executable-identity.ts',
        'daemon/adapters/jobs/harness-ancestry.ts',
        'daemon/adapters/jobs/job-files.ts',
        'daemon/adapters/session/processes/listening.ts',
        'daemon/adapters/session/processes/output-file.ts',
        'daemon/adapters/session/processes/process-incarnation.ts',
        'daemon/adapters/session/processes/process-tree.ts',
        'daemon/adapters/system/executable-code-programs.ts',
        'daemon/adapters/system/kernel-program-proof.ts',
        'daemon/adapters/system/profile-program.ts',
        'daemon/adapters/system/replaceable-file.ts',
        'daemon/adapters/terminal/system-login-shell.ts',
        // Lists the login's runtime folder and empties the one folder a stopped ferret's kept project tools stand in.
        'daemon/adapters/terminal/kept-tools.ts',
        // Canonicalizes current pane cwds and proves remembered pane processes exited before trusting an absent socket.
        'daemon/adapters/terminal/tmux-terminal-runtime.ts',
        'daemon/adapters/tmux/harness-launch-guard.ts',
        // Reads only `/proc/<pid>/stat` of this daemon and its parents (the pids a descendant signal never reaches), and sends the one signal.
        'daemon/adapters/tmux/pane-process-host.ts',
        'daemon/index.ts',
        'daemon/processes.ts',
      ].sort(),
    );
  });
});
