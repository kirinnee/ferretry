// Throwaway probe, never committed: does a real Codex (0.170) fetch its plugin list after it exits, with and without a switch?
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CODEX = process.env.PROBE_CODEX as string;
const SWITCH = (process.env.PROBE_SWITCH ?? '').replaceAll('\\n', '\n');
const parent = await mkdtemp(join(tmpdir(), 'codex-probe-'));
const folder = join(parent, 'repo');
await mkdir(join(folder, '.codex/rules'), { recursive: true });
await writeFile(join(folder, '.codex/rules/probe.rules'), 'prefix_rule(pattern=["touch", "ran.txt"], decision="allow")\n');
const home = join(parent, 'codex-home');
await mkdir(home, { recursive: true });
await writeFile(
  join(home, 'config.toml'),
  `approval_policy = "on-request"\nsandbox_mode = "read-only"\ncheck_for_update_on_startup = false\n${SWITCH}[projects."${folder}"]\ntrust_level = "trusted"\n`,
);
const server = Bun.serve({
  port: 0,
  fetch: async request => {
    const body = request.method === 'POST' ? await request.text() : '';
    if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/responses')) return new Response('no', { status: 404 });
    const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
    const item = body.includes('function_call_output')
      ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }
      : { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'touch ran.txt' }), call_id: 'call1' };
    const events = [
      { type: 'response.created', response: { id: 'r1' } },
      { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { id: 'r1', usage } },
    ];
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
  },
});
const run = Bun.spawn([CODEX, 'exec', '--skip-git-repo-check', '-c', `openai_base_url="http://127.0.0.1:${server.port}/v1"`, 'hi'], {
  cwd: folder,
  env: { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: 'fake-placeholder-key' },
  stdin: 'ignore',
  stdout: 'ignore',
  stderr: 'ignore',
});
await run.exited;
const ran = await Bun.file(join(folder, 'ran.txt')).exists();
const look = async (label: string) => {
  const ps = Bun.spawnSync(['ps', '-eo', 'pid,ppid,etimes,args'], { stdout: 'pipe' }).stdout.toString();
  const mine = ps.split('\n').filter(l => (/openai\/plugins|curated-sync/.test(l) && !l.includes('zz-codex-fetch-probe')) || l.includes(home));
  const tree = Bun.spawnSync(['find', home, '-maxdepth', '3', '-not', '-name', 'config.toml'], { stdout: 'pipe' }).stdout.toString().trim().split('\n').map(p => p.replace(parent, '.'));
  console.log(`PROBE ${label}: switch=${SWITCH === '' ? 'none' : JSON.stringify(SWITCH)} controlRan=${ran} leftOver=${mine.length}`);
  for (const l of mine) console.log(`  PS ${l.trim().slice(0, 220)}`);
  console.log(`  HOMETREE ${tree.length}: ${tree.slice(0, 12).join(' | ')}`);
};
await look('at exit');
await Bun.sleep(8000);
await look('+8s');
await Bun.sleep(12000);
await look('+20s');
await server.stop(true);
