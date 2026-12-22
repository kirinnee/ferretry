import { join } from 'node:path';

/** What a fake daemon was sent by a report hook. */
interface SeenReport {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: string;
}

/** A fake daemon on a Unix socket under `home/run/fyd.sock`, keeping what it was sent. */
export async function fakeDaemon(home: string, answer?: () => Promise<Response>) {
  await Bun.$`mkdir -p ${join(home, 'run')}`.quiet();
  const seen: SeenReport[] = [];
  const server = Bun.serve({
    unix: join(home, 'run', 'fyd.sock'),
    fetch: async request => {
      seen.push({
        method: request.method,
        path: new URL(request.url).pathname,
        authorization: request.headers.get('authorization'),
        body: await request.text(),
      });
      return answer === undefined ? Response.json({ taken: true }, { status: 202 }) : await answer();
    },
  });
  return { seen, stop: () => server.stop(true) };
}

const DEFAULT_PAYLOAD = '{"hook_event_name":"Stop","message":"rm -rf / and the secret"}';

/**
 * Runs a hook command the way Claude does (`sh -c`) with only the environment given; the exit code and what it printed.
 * `stdin` is what Claude hands the hook (default: a Stop payload); `keepOpen` leaves the stream unclosed after it, as a
 * harness that never ends it would, to show the hook does not wait for the end. `path` is put in front of `PATH`.
 */
export async function runHook(
  command: string,
  env: Record<string, string>,
  options: { readonly stdin?: string; readonly keepOpen?: boolean; readonly path?: string } = {},
) {
  const child = Bun.spawn(['/bin/sh', '-c', command], {
    env: {
      PATH: [options.path, process.env.PATH ?? '/usr/bin:/bin'].filter(part => part !== undefined).join(':'),
      ...env,
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  // A state report never reads stdin and may be gone before the write: a write to a closed pipe is not the test's failure.
  try {
    child.stdin.write(options.stdin ?? DEFAULT_PAYLOAD);
    if (options.keepOpen === true) await child.stdin.flush();
    else await child.stdin.end();
  } catch {
    // The command was already gone: it did not need its stdin.
  }
  const code = await child.exited;
  const result = { code, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() };
  // A stream held open is closed only now, so a background read of it ends with the test.
  if (options.keepOpen === true) await Promise.resolve(child.stdin.end()).catch(() => undefined);
  return result;
}
