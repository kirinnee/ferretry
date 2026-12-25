// Finds every defineState / defineConfig def reachable from (a) each plugin manifest's default export and (b) any module
// that exports one, and keys it stably across trees: `<kind>|<owner>|<name or file or dir>` (owner = manifest id, else file).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
export interface Found { key: string; def: any; where: string }
const skip = new Set(['node_modules', '.git', 'tests', 'dist', 'coverage', '.worktrees', 'examples']);
function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts') && !name.endsWith('.worker.ts')) yield p;
  }
}
const isDef = (d: any): boolean => d && typeof d === 'object' && (d.kind === 'state' || d.kind === 'config');
const nameOf = (d: any): string => String(d.name ?? d.file ?? d.dir ?? d.path ?? '?');
function reach(value: unknown, onDef: (d: any, path: string) => void, path = '', depth = 0, seen = new Set<unknown>()): void {
  if (!value || typeof value !== 'object' || depth > 7 || seen.has(value)) return;
  seen.add(value);
  if (isDef(value)) { onDef(value, path); return; }
  if (Array.isArray(value)) { value.forEach((v, i) => reach(v, onDef, `${path}[${i}]`, depth + 1, seen)); return; }
  for (const [k, v] of Object.entries(value)) { if (typeof v !== 'function') reach(v, onDef, `${path}.${k}`, depth + 1, seen); }
}
export async function collect(root: string): Promise<{ found: Map<string, Found>; errors: string[] }> {
  const found = new Map<string, Found>(); const byIdentity = new Set<unknown>(); const errors: string[] = [];
  const files = [...walk(join(root, 'packages'))];
  const manifests = files.filter(f => /(^|\/)manifest(\/index)?\.ts$/.test(f) || /\/manifest\.ts$/.test(f));
  for (const f of manifests.sort()) {
    let mod: any; try { mod = await import(f); } catch (e) { errors.push(`${relative(root, f)}: ${String(e).slice(0, 120)}`); continue; }
    const m = mod.default ?? mod.manifest;
    const owner = typeof m?.id === 'string' ? m.id : relative(root, f);
    reach(m, (d, path) => { if (byIdentity.has(d)) return; byIdentity.add(d); const key = `${d.kind}|${owner}|${nameOf(d)}`; found.set(found.has(key) ? `${key}#${path}` : key, { key, def: d, where: `${relative(root, f)}${path}` }); });
  }
  for (const f of files.sort()) {
    const text = readFileSync(f, 'utf8');
    if (!/define(State|Config)\(/.test(text)) continue;
    let mod: any; try { mod = await import(f); } catch (e) { errors.push(`${relative(root, f)}: ${String(e).slice(0, 120)}`); continue; }
    for (const [exp, v] of Object.entries(mod)) reach(v, (d, path) => { if (byIdentity.has(d)) return; byIdentity.add(d); const rel = relative(root, f); const key = `${d.kind}|file:${rel}|${nameOf(d)}`; found.set(found.has(key) ? `${key}#${exp}${path}` : key, { key, def: d, where: `${rel}#${exp}${path}` }); });
  }
  return { found, errors };
}
