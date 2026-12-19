import { afterAll, beforeAll, describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';

/**
 * `fy board decisions` as a separate process (SIT): the real `fy` entry (the compiled binary when `CLI_BIN` names one), the real
 * generated verb registry and plugin guard, talking to a loopback stand-in for the daemon that answers the board's own route.
 * The entry is run by path, not imported: a plugin reaches another package only through its contract.
 */
const ROOT = join(import.meta.dir, '../../../../..');
const CLI_DIR = join(ROOT, 'packages/cli');
const COMMAND: readonly string[] =
  (process.env.CLI_BIN ?? '') !== '' ? [process.env.CLI_BIN as string] : ['bun', join(CLI_DIR, 'bin/fy.ts')];

let home: string;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-sit-board-'));
});
afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

/** The inventory a daemon of this very build answers, read from the generated registry the way the CLI's own SIT reads it. */
const generated = readFileSync(join(CLI_DIR, 'src/generated/commands.ts'), 'utf8');
const kernelContract = /^\s*kernel: \{ manifest: \w+, contract: "([0-9a-f]+)" \}/mu.exec(generated)?.[1];
if (kernelContract === undefined) throw new Error('the generated registry has no kernel line: regenerate it');
const PLUGINS = {
  protocol: 1,
  plugins: [
    { id: 'kernel', on: true, contract: kernelContract },
    ...[...generated.matchAll(/\{ id: "([^"]+)", manifest: \w+, contract: "([0-9a-f]+)"/gu)].map(
      ([, id, contract]) => ({ id, on: true, contract }),
    ),
  ],
};

const ANSWER = {
  decisions: [
    {
      key: 'ask:A5',
      kind: 'decision',
      ask: { id: 'A5', title: 'Pick one', topic: 'A1', urgency: 1 },
      blocked: ['F1'],
      frees: ['F1', 'F2'],
      weight: 4,
    },
    { key: 'F3:decision', kind: 'decision', ask: null, blocked: ['F3'], frees: ['F3'], weight: 2 },
  ],
  topic: 'A1',
};

interface Seen {
  readonly path: string;
  readonly authorization: string | null;
}
const servers: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});
/** A loopback stand-in for the daemon: health, the plugin inventory and the board's decisions route. */
const daemon = () => {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request => {
      const url = new URL(request.url);
      seen.push({ path: `${url.pathname}${url.search}`, authorization: request.headers.get('authorization') });
      if (url.pathname === '/v1/health') return Response.json({ protocol: 1, version: '5.0.0' });
      if (url.pathname === '/v1/plugins') return Response.json(PLUGINS);
      if (url.pathname === '/v1/board/work/decisions') return Response.json(ANSWER);
      return Response.json({ error: 'no' }, { status: 404 });
    },
  });
  servers.push(server);
  return { seen, url: `http://127.0.0.1:${String(server.port)}` };
};

/** Runs `fy` with this machine's own `FY_*` variables removed, so a journey never meets a real daemon. */
const run = async (args: readonly string[], extra: Record<string, string>) => {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => value !== undefined && !name.startsWith('FY_')),
  ) as Record<string, string>;
  const proc = Bun.spawn([...COMMAND, ...args], {
    env: { ...base, NO_COLOR: '1', HOME: home, FY_HOME: join(home, 'fy-home'), ...extra },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
};

describe('fy board decisions (SIT)', () => {
  it('asks the daemon for the topic’s decisions and draws them ranked, the one nobody asked about last', async () => {
    const { url, seen } = daemon();
    const actual = await run(['board', 'decisions', '--topic', 'a1'], { FY_URL: url, FY_TOKEN: 'owner-token' });
    should(actual.code).equal(0);
    should(actual.out)
      .match(/1\. \^A5 Pick one/u)
      .and.match(/frees 2 \(weight 4\)/u);
    should(actual.out.indexOf('^A5')).be.below(actual.out.indexOf('&F3'));
    const request = seen.find(candidate => candidate.path.startsWith('/v1/board/work/decisions'));
    should(request?.path).equal('/v1/board/work/decisions?topic=A1');
    should(request?.authorization).equal('Bearer owner-token');
  });

  it('prints the daemon’s answer as JSON with --json', async () => {
    const { url } = daemon();
    const actual = await run(['board', 'decisions', '--json'], { FY_URL: url, FY_TOKEN: 'owner-token' });
    should(actual.code).equal(0);
    should(JSON.parse(actual.out)).eql(ANSWER);
  });
});
