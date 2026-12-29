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

/** A hook that reads nothing may be gone before its input is written: the closed pipe (EPIPE) is then no fault of the hook. */
async function unlessGone(act: () => Promise<unknown>): Promise<void> {
  try {
    await act();
  } catch (error) {
    if ((error as { readonly code?: string }).code !== 'EPIPE') throw error;
  }
}

/**
 * Runs a hook command the way Claude does (`sh -c`) with only the environment given; the exit code and what it printed.
 * `stdin` is what Claude hands the hook (default: a Stop payload), handed over at the start; `keepOpen` hands it through a
 * pipe that is then left unclosed, as a harness that never ends it would, to show the hook does not wait for the end.
 * `path` is put in front of `PATH`.
 */
export async function runHook(
  command: string,
  env: Record<string, string>,
  options: { readonly stdin?: string; readonly keepOpen?: boolean; readonly path?: string; readonly cwd?: string } = {},
) {
  const payload = options.stdin ?? DEFAULT_PAYLOAD;
  const spawned = {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: {
      PATH: [options.path, process.env.PATH ?? '/usr/bin:/bin'].filter(part => part !== undefined).join(':'),
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  } as const;
  const finish = async (child: { exited: Promise<number>; stdout: ReadableStream; stderr: ReadableStream }) => ({
    code: await child.exited,
    out: await new Response(child.stdout).text(),
    err: await new Response(child.stderr).text(),
  });
  if (options.keepOpen !== true)
    return await finish(Bun.spawn(['/bin/sh', '-c', command], { ...spawned, stdin: Buffer.from(payload) }));
  const child = Bun.spawn(['/bin/sh', '-c', command], { ...spawned, stdin: 'pipe' });
  await unlessGone(async () => {
    await child.stdin.write(payload);
    await child.stdin.flush();
  });
  const result = await finish(child);
  // A stream held open is closed only now, so a background read of it ends with the test.
  await unlessGone(async () => await child.stdin.end());
  return result;
}
