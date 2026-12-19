/**
 * THE NO-OUTBOUND CHECK: a TCP SNAPSHOT from `ss -tnp`, filtered to this test process and every process under it (Chromium and
 * its helpers). Every TCP socket they own AT THAT MOMENT must have a loopback peer; anything else is listed. It is a snapshot
 * taken between steps, not a capture of every connection ever made, and it says so. An `ss` that fails is a failed check, never
 * an empty one. The run log carries the verdict.
 */
import { spawnSync } from 'node:child_process';

/** This process and all its descendants, by walking `ps`. */
const familyPids = (): Set<number> => {
  const table = spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.trim().split('\n');
  const children = new Map<number, number[]>();
  for (const line of table) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (pid === undefined || parent === undefined) continue;
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const family = new Set<number>([process.pid]);
  for (const pid of family) for (const child of children.get(pid) ?? []) family.add(child);
  return family;
};

const isLoopback = (address: string): boolean => /^(127\.|\[::1\]|\[::ffff:127\.)/.test(address);

/** What the process is: the test runner, Chromium's own browser process (no `--type`), or one of its helpers (`--type=...`). */
const whoIs = (pid: number | undefined): string => {
  if (pid === undefined) return 'unknown';
  if (pid === process.pid) return 'the test process';
  const command = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout;
  const type = /--type=([a-z-]+)/.exec(command)?.[1];
  return /chrome|chromium/i.test(command)
    ? type === undefined
      ? "Chromium's browser process"
      : `Chromium ${type} process`
    : 'another process';
};

export interface OutboundProof {
  /** TCP sockets the family owned when asked. */
  readonly owned: number;
  /** Peers that were NOT loopback (empty is the proof). */
  readonly outbound: readonly string[];
}

export const outboundProof = (): OutboundProof => {
  const family = familyPids();
  const snapshot = spawnSync('ss', ['-tnpH'], { encoding: 'utf8' });
  if (snapshot.error !== undefined || snapshot.status !== 0)
    throw new Error(
      `the TCP snapshot failed (ss ${snapshot.error === undefined ? `exited ${String(snapshot.status)}` : snapshot.error.message}): ${snapshot.stderr.trim().slice(0, 120)}`,
    );
  const rows = snapshot.stdout.trim().split('\n').filter(Boolean);
  let owned = 0;
  const outbound: string[] = [];
  for (const row of rows) {
    const pids = [...row.matchAll(/pid=(\d+)/g)].map(match => Number(match[1]));
    if (!pids.some(pid => family.has(pid))) continue;
    owned += 1;
    const columns = row.trim().split(/\s+/);
    const peer = columns[4] ?? '';
    if (!isLoopback(peer)) outbound.push(`${row.trim().slice(0, 160)} [${whoIs(pids.find(pid => family.has(pid)))}]`);
  }
  return { owned, outbound };
};
