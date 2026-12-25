// OLD-shaped documents (as the OLD build wrote them) parsed with THIS tree's schemas. Run in OLD and TIP: same inputs.
import { join } from 'node:path';
import { collect } from './collect.ts';
const root = process.argv[2] as string;
const { found } = await collect(root);
const cfg = (pred: (d: any, k: string) => boolean) => [...found.entries()].find(([k, f]) => pred(f.def, k))?.[1].def;
const mod = async (f: string, e: string) => { try { return (await import(join(root, f)))[e]; } catch { return undefined; } };
const cases: [string, any, unknown][] = [];
const runtimes = cfg((d, k) => d.kind === 'config' && k.startsWith('config|runtimes|') && d.shape === 'collection' && d.schema?.safeParse({ login: 'work', profile: 'p1' }).success === true);
const warden = cfg(d => d.kind === 'config' && d.file === 'warden.yaml');
const proxies = cfg(d => d.kind === 'config' && d.file === 'proxies.yaml');
const layoutFile = cfg(d => d.kind === 'config' && d.file === 'layout.yaml');
const layoutItem = cfg((d, k) => d.kind === 'config' && k.startsWith('config|layouts|') && d.schema?.shape?.nav !== undefined);
const theme = cfg((d, k) => d.kind === 'config' && k.startsWith('config|layouts|') && d.schema?.safeParse({ id: 't1', label: 'T' }).success === true);
const layoutBase = { id: 'mine', label: 'Mine', nav: { side: 'left', style: 'dock', labels: 'icons' } };
cases.push(['runtimes/<name>.yaml with the old `agent: true` flag', runtimes?.schema, { login: 'work', profile: 'p1', agent: true }]);
cases.push(['runtimes/<name>.yaml (no old key)', runtimes?.schema, { login: 'work', profile: 'p1' }]);
cases.push(['warden.yaml revive.cooldownMinutes: 30', warden?.schema, { revive: { cooldownMinutes: 30 } }]);
cases.push(['warden.yaml revive.windowMinutes only', warden?.schema, { revive: { windowMinutes: 15 } }]);
cases.push(['proxies.yaml pool with ${secret:PROXY_US1_USER}', proxies?.schema, { pool: { us1: { url: 'http://proxy.example.com:8080', username: '${secret:PROXY_US1_USER}', password: '${secret:PROXY_US1_PASS}' } } }]);
cases.push(['proxies.yaml pool with ${secret:PROXY_POOL_US1_USER}', proxies?.schema, { pool: { us1: { url: 'http://proxy.example.com:8080', username: '${secret:PROXY_POOL_US1_USER}', password: '${secret:PROXY_POOL_US1_PASS}' } } }]);
cases.push(['layout.yaml overrides nav.side: top', layoutFile?.schema, { overrides: { nav: { side: 'top' } } }]);
cases.push(['layout.yaml overrides nav.style: bar', layoutFile?.schema, { overrides: { nav: { style: 'bar' } } }]);
cases.push(['layout.yaml overrides nav.side: right', layoutFile?.schema, { overrides: { nav: { side: 'right' } } }]);
cases.push(['layouts/<name>.yaml nav.side: left (current)', layoutItem?.schema, layoutBase]);
cases.push(['themes/<name>.yaml with the old top-level `base:` key', theme?.schema, { id: 't1', label: 'T', base: 'studio' }]);
cases.push(['themes/<name>.yaml with the old style id `aqua`', theme?.schema, { id: 't1', label: 'T', style: 'aqua' }]);
const fsd = await mod('packages/core/ferrets/contract/view/ferret-view.ts', 'LaunchInstructionSectionSchema');
cases.push(['ferret launch record section id `attention`', fsd, { id: 'attention', chars: 10 }]);
cases.push(['ferret launch record section id `notify`', fsd, { id: 'notify', chars: 10 }]);
const acct = await mod('packages/plugins/accounts/contract/routes/accounts.ts', 'AccountIndexDocumentSchema');
const acc = (kind?: string) => ({ format: 1, accounts: { 'acct-one': { key: 'k1', label: 'x', seals: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...(kind ? { kind } : {}) } }, signIns: {} });
cases.push(['accounts.json account with NO `kind` (written before kinds)', acct, acc()]);
cases.push(['accounts.json account with kind: login', acct, acc('login')]);
for (const [name, schema, doc] of cases) {
  if (!schema?.safeParse) { console.log(`?      ${name}: schema not found in this tree`); continue; }
  const r = schema.safeParse(doc);
  console.log(`${r.success ? 'ACCEPT' : 'REJECT'} ${name}${r.success ? '' : ' :: ' + r.error.issues.slice(0, 2).map((i: any) => `${i.path.join('.')}: ${i.message.slice(0, 70)}`).join(' | ')}`);
}
