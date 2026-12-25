// counts file operations (main thread) and messages posted to worker threads, from before any module loads
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require('node:fs');
export const tally: Record<string, number> = {};
(globalThis as any).__bfTally = tally;
const bump = (k: string) => { tally[k] = (tally[k] ?? 0) + 1; };
const wrap = (obj: any, names: string[], prefix: string) => {
  for (const n of names) {
    const orig = obj[n];
    if (typeof orig !== 'function') continue;
    obj[n] = function (this: unknown, ...a: unknown[]) { bump(prefix + n); return orig.apply(this, a); };
  }
};
wrap(fs, ['readFileSync','readdirSync','statSync','lstatSync','openSync','readSync','realpathSync','existsSync','accessSync','readFile','readdir','stat','lstat','open','realpath','access'], 'fs.');
wrap(fs.promises, ['readFile','readdir','stat','lstat','open','realpath','access','opendir'], 'fsp.');
const W: any = (globalThis as any).Worker;
if (W?.prototype?.postMessage) {
  const orig = W.prototype.postMessage;
  W.prototype.postMessage = function (this: unknown, m: any, ...r: unknown[]) {
    const op = typeof m === 'object' && m !== null && 'op' in m ? String(m.op) : 'other';
    bump('worker.' + op);
    return orig.call(this, m, ...r);
  };
}
