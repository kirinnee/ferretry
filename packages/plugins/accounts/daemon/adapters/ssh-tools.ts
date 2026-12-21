/**
 * The two OpenSSH programs the owner's key service needs, run by the real absolute path the locator found (never a ferret's file):
 * `ssh-keygen -y` reads a pasted private key on STDIN (`/dev/stdin` is the pipe, never a file) and prints its public half, and
 * `ssh-keyscan` prints the host keys a server shows, for the owner to compare. A key with a passphrase fails the first, because
 * the empty passphrase is tried and ssh-keygen is never given a terminal to ask on.
 */
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { HostKey } from '../../contract/routes/index.ts';
import { generateEd25519 } from '../lib/ssh-agents/openssh.ts';
import { hostKeyOfScanLine } from '../lib/ssh-keys/fingerprint.ts';
import type { SshKeyTools } from '../lib/ssh-keys/service.ts';

/** How long one `ssh-keygen` or `ssh-keyscan` may take. */
const TOOL_TIMEOUT_MS = 10_000;
/** A one-line public key: its type, a base64 blob and an optional comment. */
const PUBLIC_LINE = /^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}(?: .*)?$/u;

export function sshKeyTools(
  spawn: Pick<SpawnPort, 'run'>,
  programs: {
    readonly keygen: () => Promise<{ readonly program: string }>;
    readonly keyscan: () => Promise<{ readonly program: string }>;
  },
): SshKeyTools {
  return {
    generate: comment => generateEd25519(comment),
    publicKeyOf: async privateKey => {
      const run = await spawn
        .run((await programs.keygen()).program, ['-y', '-P', '', '-f', '/dev/stdin'], {
          sealed: true,
          stdin: privateKey,
          timeout: milliseconds(TOOL_TIMEOUT_MS),
        })
        .catch(() => undefined);
      const line = run?.exitCode === 0 ? run.stdout.trim().split('\n')[0] : undefined;
      return line !== undefined && PUBLIC_LINE.test(line) ? line : undefined;
    },
    scan: async (host, port) => {
      const run = await spawn
        .run(
          (await programs.keyscan()).program,
          ['-T', '5', '-t', 'ed25519,ecdsa,rsa', ...(port === undefined ? [] : ['-p', String(port)]), '--', host],
          { sealed: true, timeout: milliseconds(TOOL_TIMEOUT_MS) },
        )
        .catch(() => undefined);
      const keys: HostKey[] = [];
      for (const line of (run?.stdout ?? '').split('\n')) {
        const key = hostKeyOfScanLine(line);
        if (key !== undefined && !keys.some(each => each.type === key.type)) keys.push(key);
      }
      if (keys.length === 0) throw new Error(`${host} showed no host key (is it reachable on that port?)`);
      return keys;
    },
  };
}
