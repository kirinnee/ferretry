import { it } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PROBE = `const fs=require('fs');const l=(p,f)=>{try{return fs.readlinkSync('/proc/'+p+'/fd/'+f)}catch{return '-'}};
const up=fs.readdirSync('/proc/'+process.ppid+'/fd').map(f=>l(process.ppid,f));
const held=x=>{const m=/^(pipe|socket):\\[(\\d+)\\]$/.exec(x);if(!m)return 'n/a';return m[1]==='pipe'?up.includes(x):[1,-1].some(s=>up.includes('socket:['+(Number(m[2])+s)+']'))};
const line='LINES '+process.argv[3]+' parent='+fs.readFileSync('/proc/'+process.ppid+'/comm','utf8').trim()+' stdin='+l('self',0)+' held='+held(l('self',0))+' stdout='+l('self',1)+' held='+held(l('self',1))+' names='+Object.keys(process.env).filter(n=>/CODEX/.test(n)).join(',');
fs.appendFileSync(process.argv[2],line+'\\n');console.log('measured');setTimeout(()=>{},400);`;

for (const [mode, features] of [['unified', ''], ['plain', 'unified_exec = false\n']] as const)
  it(`codex lines ${mode}`, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'fy-codex-lines-'));
    const [home, out, probe] = [path.join(root, 'home'), path.join(root, 'out'), path.join(root, 'probe.js')];
    mkdirSync(home); writeFileSync(probe, PROBE);
    const run = (name: string) => `true | cat; exec ${process.execPath} ${probe} ${out} ${name}`;
    let calls = 0; const seen: string[] = [];
    const plan = [
      { name: 'exec_command', arguments: JSON.stringify({ cmd: run('exec'), yield_time_ms: 3000 }) },
      { name: 'exec_command', arguments: JSON.stringify({ cmd: run('exec-tty'), tty: true, yield_time_ms: 3000 }) },
      { name: 'exec_command', arguments: JSON.stringify({ cmd: run('exec-background'), yield_time_ms: 250 }) },
      { name: 'shell_command', arguments: JSON.stringify({ command: run('shell_command'), timeout_ms: 8000 }) },
      { name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', run('shell')], timeout_ms: 8000 }) },
    ];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const text = await request.text(); if (!text.startsWith('{')) return new Response('{}');
      const body = JSON.parse(text) as { tools?: { name?: string; type?: string }[]; input?: { type?: string; output?: unknown }[] };
      if (calls === 0) seen.push('tools ' + (body.tools ?? []).map(t => t.name ?? t.type).join(','));
      for (const i of (body.input ?? []).slice(-1)) seen.push(`${String(i.type)} ${JSON.stringify(i.output ?? '').slice(0, 160)}`);
      const step = plan[calls]; calls += 1; const n = String(calls);
      const item = step === undefined ? { type: 'message', id: `m${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] } : { type: 'function_call', id: `f${n}`, call_id: `c${n}`, ...step };
      const response = { id: `r${n}`, object: 'response', created_at: 1, model: 'fake-model' };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
      return new Response([{ type: 'response.created', response: { ...response, status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { ...response, status: 'completed', output: [item], usage } }].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    } });
    writeFileSync(path.join(home, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\ncheck_for_update_on_startup = false\n[mcp_servers.control]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(probe)}, ${JSON.stringify(out)}, "mcp-server"]\n[model_providers.fake]\nname = "fake"\nbase_url = "http://127.0.0.1:${String(server.port)}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n[features]\nplugins = false\napps = false\nresponses_websockets = false\nresponses_websockets_v2 = false\n${features}`);
    writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'synthetic-not-a-real-key' }), { mode: 0o600 });
    const child = Bun.spawn([process.env.CODEX_SIT_BINARY as string, 'exec', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', 'go'], { cwd: root, env: { PATH: process.env.PATH, HOME: root, CODEX_HOME: home, SHELL: Bun.which('bash') ?? '' }, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', timeout: 60_000 });
    const err = await new Response(child.stderr).text(); await child.exited; server.stop(true);
    console.log(`MODE ${mode}\n${existsSync(out) ? readFileSync(out, 'utf8') : 'nothing'}\nSEEN ${seen.join('\nSEEN ')}\nERR ${err.slice(-600)}`);
  }, 90_000);
