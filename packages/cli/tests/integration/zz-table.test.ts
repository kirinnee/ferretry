import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, setDefaultTimeout } from 'bun:test';
import { NUMBER, REPO } from './support/merge-names.ts';
import { checkoutOf, connectedProject } from './support/merge-world.ts';
import { bootRealDaemon } from './support/real-daemon.ts';
setDefaultTimeout(500_000);
const O = '0'.repeat(64);
const IDS = { plain: 'mwbn0101-5e55c4ee', norec: 'mwbn0102-5e55c4ee', noruntime: 'mwbn0103-5e55c4ee', sixth: 'mwbn0104-5e55c4ee' };
const rec = (mode: string) => JSON.stringify({ format: 1, runtime: 'garden', sections: { 'permission-mode': createHash('sha256').update(`"${mode}"`).digest('hex'), 'fixed-layer': O, settings: O, hooks: O } });
for (const mode of ['skip', 'auto'] as const)
  it(`table ${mode}`, async () => {
    const folder = 'user-home/orchard';
    const d = await bootRealDaemon(
      [
        { id: IDS.plain, mode: 'interactive', runtime: 'garden', folder },
        { id: IDS.norec, mode: 'interactive', runtime: 'garden', folder },
        { id: IDS.noruntime, mode: 'interactive', folder },
        { id: IDS.sixth, mode: 'interactive', runtime: 'garden', folder },
      ],
      {
        'config/logins/claude-you.yaml': 'harness: claude-code\nstore: ferretry\n',
        'config/profiles/default.yaml': 'contents: []\n',
        'config/runtimes/garden.yaml': 'login: claude-you\nprofile: default\n',
        'config/harness-claude-code.yaml': `permissionMode: ${mode}\nchannels: false\n`,
        [`state/claude-code/launch-settings/${IDS.plain}.json`]: rec(mode),
        [`state/claude-code/launch-settings/${IDS.sixth}.json`]: rec(mode),
      },
      { workOn: true, preload: join(import.meta.dir, 'support/stand-in-github-preload.ts') },
    );
    try {
      const project = await connectedProject(d);
      const at = checkoutOf(d);
      mkdirSync(join(at, 'logs'), { recursive: true });
      writeFileSync(join(at, 'logs/shop.txt'), 'fine\n');
      writeFileSync(join(at, '.env'), 'A=b\n');
      let n = 0;
      const until = (days: number) => ['--until', new Date(Date.now() + days * 86_400_000 - 60_000).toISOString()];
      const go = async (who: string, label: string, kind: string, target: string, rule: string, extra: string[] = until(29)) => {
        n += 1;
        const title = `${['Kettle','Fountain','Lamp','Gate','Orchard','Bakery','Harbour','Library','Tower','Meadow','Bridge','Garden','Kitchen','Window','Clock'][n - 1] ?? 'Row'} ${crypto.randomUUID().slice(0, 6)}`;
        const made = await d.fy(who, ['task', 'new', title, '--kind', 'chore', '--ask', `Please watch: ${title}`, '--ask-source', 'the owner', '--assignee', who, '--new', '--json'], at);
        const id = (made.json as { task?: { id: string } })?.task?.id;
        if (id === undefined) return console.log(`ROW ${mode} | ${label} | NO TASK: ${(made.err + made.out).slice(0, 300)}`);
        const tr = await d.fy(who, ['task', 'triage', id, '--kind', 'watch', '--size', 'tiny', '--risk', 'low'], at);
        if (tr.code !== 0) return console.log(`ROW ${mode} | ${label} | NO TRIAGE: ${(tr.err + tr.out).slice(0, 300)}`);
        const run = await d.fy(who, ['watch', 'start', id, '--probe', kind, '--target', target, '--every', '600', '--rule', rule, '--wake', who, ...extra], at);
        const last = run.out.trimEnd().split('\n').at(-1);
        console.log(`ROW ${mode} | ${label} | ${run.code === 0 ? (last?.startsWith('WATCHING') ? 'STARTS' : 'ASKS') : 'REFUSED'} | ${run.code === 0 ? last : run.err.trim().slice(0, 300)}`);
      };
      const P = IDS.plain;
      await go(P, 'command', 'command', 'true', 'exit-nonzero');
      await go(P, 'file in own folder', 'file', 'logs/shop.txt', 'contains:broken');
      await go(P, 'page example', 'http', 'https://example.com/shop', 'contains:broken');
      await go(P, 'github', 'github', `${REPO}#${String(NUMBER)}`, 'changed');
      const Q = IDS.sixth;
      await go(Q, 'file env', 'file', '.env', 'contains:broken');
      await go(Q, 'page on this machine', 'http', 'http://127.0.0.1:9/x', 'contains:broken');
      await go(Q, 'page with a query', 'http', 'https://example.com/shop?said=hello', 'contains:broken');
      await go(Q, 'command with gh', 'command', 'gh pr view 1', 'exit-nonzero');
      await go(Q, 'no end given', 'command', 'true', 'exit-nonzero', []);
      await go(Q, 'an end after forty days', 'command', 'true', 'exit-nonzero', until(40));
      await go(Q, 'a fifth', 'command', 'true', 'exit-nonzero');
      await go(Q, 'a sixth', 'command', 'true', 'exit-nonzero');
      await go(IDS.norec, 'no launch known', 'command', 'true', 'exit-nonzero');
      await go(IDS.norec, 'no launch known file', 'file', 'logs/shop.txt', 'contains:broken');
      await go(IDS.noruntime, 'no runtime named', 'command', 'true', 'exit-nonzero');
      const items = JSON.parse((await d.call('GET', '/v1/agenda/asks?in=me')).text) as { rows: { title: string; state: string; ferret?: string }[] };
      console.log(`ITEMS ${mode} ${String(items.rows.filter(r => r.state === 'open').length)}: ${items.rows.filter(r => r.state === 'open').slice(0, 4).map(r => r.title).join(' | ')} (project ${project === '' ? 'none' : 'there'})`);
      expect(n).toBe(15);
    } finally {
      await d.dispose();
    }
  });
