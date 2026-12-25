import { OLD_CHATS } from './old-chats.ts';
import { parse, FORMAT_VERSION, UNTRUSTED_LIMITS } from 'durian-hypermedia';
/** What each old message becomes: the kinds of its blocks, and its problems. */
console.log('FORMAT', FORMAT_VERSION, JSON.stringify(UNTRUSTED_LIMITS));
for (const chat of OLD_CHATS) for (const line of chat.lines) {
  if (line.by !== 'agent' || (chat.id === 'C9' && !/C9-00\d\d/.test(line.text))) continue;
  const mark = line.text.slice(0, 60).split('\n')[0];
  const from = performance.now();
  try {
    const doc = parse(line.text, { limits: UNTRUSTED_LIMITS } as never) as unknown as { blocks: { type: string; lang?: string }[]; problems?: { line?: number; message?: string }[] };
    console.log(`KIND ${mark} :: ${doc.blocks.map(b => b.type + (b.lang ? ':' + b.lang : '')).join(' ').slice(0, 300)} :: ${(doc.problems ?? []).map(p => `${p.line}: ${p.message}`).join(' / ').slice(0, 300)}`);
    if (performance.now() - from > 200) console.log(`SLOW ${mark} ${Math.round(performance.now() - from)} ms`);
  } catch (error) { console.log(`KIND ${mark} :: THREW ${String(error).slice(0, 200)}`); }
}
// every language word people write after three backticks: which are parts now?
const words = 'ts tsx js jsx json jsonc yaml toml xml html css scss python py rust go java kotlin swift c cpp csharp php ruby lua r sql graphql diff patch sh bash zsh console shellsession terminal text txt log http curl csv tsv ini env dockerfile makefile nix md markdown mermaid math latex tex katex graph dot graphviz plantuml state class er sequence gantt timeline calendar pie chart map geojson svg diagram flow tree table data stats quiz poll note video audio pdf image gallery stage scene regex calculator explore schema openapi proto hcl terraform vim asm haskell scala elixir erlang clojure dart zig'.split(' ');
const T = '```';
for (const w of words) for (const body of ['a: 1\nb: 2', 'GET /a\nx -> y']) {
  const doc = parse(`${T}${w}\n${body}\n${T}`) as unknown as { blocks: { type: string }[] };
  const kinds = doc.blocks.map(b => b.type).join('+');
  console.log(`WORD ${w} ${kinds}`);
}
