// Throwaway: rules and selectors per sheet of durian-markdown's generated stylesheet (what vite-durian.ts reads, before it drops sheets)
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const root = dirname(createRequire(join(process.cwd(), 'packages/plugins/conversation/package.json')).resolve('durian-markdown/package.json'));
const { buildCss } = await import(join(root, 'scripts/build-css.ts'));
const css: string = buildCss();
const marks = [...css.matchAll(/^\/\* ---- (.*?) ---- \*\/$/gmu)];
const count = (text: string) => {
  const t = text.replace(/\/\*[\s\S]*?\*\//g, '');
  let rules = 0, selectors = 0, depth = 0, start = 0; const stack: boolean[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '{') {
      const pre = t.slice(start, i).trim(); start = i + 1;
      if (pre.startsWith('@')) { stack.push(/^@(media|supports|layer|container|scope)\b/.test(pre)); }
      else if (stack.length > 0 && stack.includes(false)) { stack.push(false); }
      else { rules++; let d = 0, n = 1; for (const ch of pre) { if (ch === '(' || ch === '[') d++; else if (ch === ')' || ch === ']') d--; else if (ch === ',' && d === 0) n++; } selectors += n; stack.push(false); }
      depth++;
    } else if (c === '}') { stack.pop(); depth--; start = i + 1; } else if (c === ';' && depth === 0) start = i + 1;
  }
  return { rules, selectors };
};
let totR = 0, totS = 0;
console.log('RULECOUNT sheet | rules | selectors | kb');
marks.forEach((m, k) => { const seg = css.slice(m.index, marks[k + 1]?.index); const r = count(seg); totR += r.rules; totS += r.selectors; console.log(`RULECOUNT ${m[1]} | ${r.rules} | ${r.selectors} | ${(seg.length / 1024).toFixed(1)}`); });
console.log(`RULECOUNT TOTAL | ${totR} | ${totS} | ${(css.length / 1024).toFixed(1)}`);
