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

/** Runs a hook command the way Claude does (`sh -c`) with only the environment given; the exit code and what it printed. */
export async function runHook(command: string, env: Record<string, string>) {
  const child = Bun.spawn(['/bin/sh', '-c', command], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
    stdin: Buffer.from('{"hook_event_name":"Stop","message":"rm -rf / and the secret"}'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const code = await child.exited;
  return { code, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() };
}
