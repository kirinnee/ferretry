/** Made-up OLD conversations, as earlier versions wrote them: every kind of thing a message can hold. No real name, path or number. */
import { deflateSync } from 'node:zlib';

export interface OldLine { readonly by: 'agent' | 'person' | 'raw'; readonly text: string; readonly content?: unknown }
export interface OldChat { readonly id: string; readonly title: string; readonly lines: readonly OldLine[] }

const T = '```';
const fence = (info: string, body: string): string => `${T}${info}\n${body}\n${T}`;
const draw = (type: string, alt: string, body: string, more = ''): string => fence(['fy', 'render'].join('-'), `type: ${type}\nalt: ${alt}\n${more}---\n${body}`);

/** A small picture made here: coloured stripes, `w` by `h`, always the same bytes. */
export const png = (w: number, h: number): Buffer => {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const at = y * (w * 3 + 1) + 1 + x * 3;
      const band = Math.floor((x * 6) / w);
      raw[at] = 40 + band * 35;
      raw[at + 1] = 90 + Math.floor((y * 120) / h);
      raw[at + 2] = 200 - band * 25;
    }
  const part = (name: string, body: Buffer): Buffer => {
    const head = Buffer.concat([Buffer.from(name, 'latin1'), body]);
    const out = Buffer.alloc(head.length + 8);
    out.writeUInt32BE(body.length, 0);
    head.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(head) >>> 0, head.length + 4);
    return out;
  };
  const size = Buffer.alloc(13);
  size.writeUInt32BE(w, 0);
  size.writeUInt32BE(h, 4);
  size[8] = 8;
  size[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', size), part('IDAT', deflateSync(raw)), part('IEND', Buffer.alloc(0))]);
};

const chat = (id: string, title: string, parts: readonly (readonly [string, string] | OldLine)[]): OldChat => ({
  id,
  lines: parts.map((one, n) => ('by' in one ? one : { by: 'agent' as const, text: `${id}-${String(n + 1).padStart(2, '0')} · ${one[0]}\n\n${one[1]}` })),
  title,
});
const person = (text: string, content?: unknown): OldLine => ({ by: 'person', content, text });

const table = (columns: number, rows: number): string => {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [
    line(Array.from({ length: columns }, (_, c) => `Column ${c + 1}`)),
    line(Array.from({ length: columns }, (_, c) => ['---', ':--', ':-:', '--:'][c % 4] ?? '---')),
    ...Array.from({ length: rows }, (_, r) => line(Array.from({ length: columns }, (_, c) => (c === 0 ? `Row ${r + 1}` : `${(r + 1) * (c + 3)}`)))),
  ].join('\n');
};

const words = chat('C1', 'words', [
  ['Headings', '# One\n\nText under one.\n\n## Two\n\nText under two.\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six\n\nSetext one\n==========\n\nSetext two\n----------\n\nAfter.'],
  ['Lists', '- first\n- second\n  - inside, with **bold**\n    - deeper, with `code`\n      - and deeper\n- third\n\n1. one\n2. two\n   1. two a\n   2. two b\n\n      a paragraph inside the item\n3. three\n\n7. starts at seven\n8. eight\n\n- [x] done\n- [ ] open\n  - [ ] open inside'],
  ['Marks in a line', 'This is **bold**, *italic*, ***both***, ~~gone~~, `inline code`, ``code with a ` tick``, a [link](https://example.com/a?b=c&d=e), <https://example.com>, https://example.com/bare and an email me@example.com.\nA soft line break here.  \nA hard one here.\\\nAnd a hard one by a backslash.'],
  ['Quotes and a rule', '> A quote with **bold**.\n>\n> Second paragraph.\n>\n> > A quote in the quote.\n>\n> - a list in it\n\n---\n\nAfter the rule.'],
  ['Notes of the GitHub kind', '> [!NOTE]\n> A note.\n\n> [!TIP]\n> A tip.\n\n> [!IMPORTANT]\n> Important.\n\n> [!WARNING]\n> A warning.\n\n> [!CAUTION]\n> Careful.'],
  ['Footnotes', 'A fact with a footnote[^1] and one more[^long].\n\n[^1]: The first note.\n[^long]: The second note, with `code` and a [link](https://example.com).'],
  ['Many scripts', 'ünïcödé, Ελληνικά, Русский, 日本語の文章です。中文句子。한국어 문장.\n\nمرحبا، هذه جملة عربية مع كلمة English داخلها.\n\n👩‍👩‍👧 🇸🇬 👍🏽 ✅ ❌ → ≤ ≥ ≠ ½ …'],
  ['A very long word', `${'supercalifragilistic'.repeat(14)}\n\n/home/someone/a/very/long/path/${'folder/'.repeat(22)}file.ts`],
  ['A long answer', Array.from({ length: 24 }, (_, n) => `Paragraph ${n + 1}. The build is green, the check found two small things, and both have a cure. ${'It took a while, but it is done. '.repeat(n % 5)}`).join('\n\n')],
]);

const tables = chat('C2', 'tables', [
  ['Small', table(3, 4)],
  ['Wide', table(14, 6)],
  ['Long', table(4, 60)],
  ['Words and code in the cells', '| What | Why | Where |\n|---|---|---|\n| `bun test --timeout 120000` | A long sentence that has to break into several lines because the cell is narrow on a phone | `packages/app/src/some/long/path/file-name.ts:120` |\n| **bold** and *italic* | a [link](https://example.com) and `a \\| pipe` | ✅ |\n| empty next | | |\n| ~~old~~ | line one<br>line two | 1,234.50 |'],
  ['Not quite a table', '| only one line |\n\n| a | b |\n|---|\n| too few marks | here |\n\nName | Number\n--- | ---:\nno outer bars | 12\nsecond | 7'],
  ['In a list and in a quote', '- a list\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n\n> | c | d |\n> |---|---|\n> | 3 | 4 |'],
]);

const code = chat('C3', 'code', [
  ['TypeScript', fence('ts', 'interface Row<T> { readonly id: string; value?: T }\n// a comment\nexport const sum = (all: readonly number[]): number => all.reduce((a, b) => a + b, 0);\nconst text = `template ${sum([1, 2, 3])}`;\nif (text !== \'\') throw new Error("no");')],
  ['Ten languages', [['python', 'def f(x: int) -> str:\n    """Doc."""\n    return f"{x!r}"'], ['rust', 'fn main() { let v: Vec<u8> = vec![1, 2]; println!("{:?}", v); }'], ['go', 'func main() { fmt.Println("hi", 1<<3) }'], ['json', '{ "a": [1, 2.5, null, true], "b": { "c": "d" } }'], ['yaml', 'a: 1\nb:\n  - c\n  - "d"  # note'], ['sh', 'set -eu\nfor f in *.ts; do echo "$f" | sed "s/a/b/"; done'], ['sql', "SELECT id, count(*) FROM rows WHERE name LIKE '%a%' GROUP BY id;"], ['css', '.a > .b:hover { color: #123456; margin: 0 auto; }'], ['html', '<div class="a">Text &amp; <b>bold</b></div>'], ['nix', '{ pkgs, ... }: { home.packages = [ pkgs.bun ]; }']].map(([l, b]) => fence(l ?? '', b ?? '')).join('\n\n')],
  ['A diff', fence('diff', 'diff --git a/x.ts b/x.ts\n@@ -1,4 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;')],
  ['Long lines', fence('ts', `const long = '${'a long line that does not end '.repeat(14)}';\nconst short = 1;`)],
  ['No language, and one nobody knows', `${fence('', 'plain text\n  with spaces\n\tand a tab')}\n\n${fence('klingon', 'Qapla\' = 1')}\n\n    four spaces make code too\n    second line`],
  ['With a title and marks', `${fence('ts title="src/a.ts" {2}', 'const a = 1;\nconst b = 2;')}\n\n${fence('ts:src/b.ts', 'export {};')}`],
  ['A fence in a fence', '````md\nText\n\n```ts\nconst a = 1;\n```\n````\n\n~~~\ntildes\n~~~'],
  ['300 lines', fence('ts', Array.from({ length: 300 }, (_, n) => `export const row${n} = { id: ${n}, name: 'row ${n}' }; // line ${n}`).join('\n'))],
  ['In a list', `1. Do this:\n\n   ${fence('sh', 'bun install').replaceAll('\n', '\n   ')}\n\n2. Then this.`],
  ['A fence that never ends', `${T}ts\nconst cut = true;\n// the answer was cut here`],
]);

const diagrams = chat('C4', 'diagrams', [
  ['Flow, top down', fence('mermaid', 'flowchart TB\n  A[Request] --> B{Cached?}\n  B -->|yes| C[Serve it]\n  B -->|no| D[Fetch it]\n  D --> C')],
  ['Flow, left to right and wide', fence('mermaid', `graph LR\n${Array.from({ length: 9 }, (_, n) => `  S${n}[Step number ${n}] --> S${n + 1}[Step number ${n + 1}]`).join('\n')}`)],
  ['Sequence', fence('mermaid', 'sequenceDiagram\n  participant P as Phone\n  participant M as Machine\n  P->>M: open the chat\n  M-->>P: the last 50 rows\n  Note over P,M: one session\n  loop every 3 s\n    P->>M: anything new?\n  end')],
  ['State', fence('mermaid', 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Working: a message\n  Working --> Idle: done\n  Working --> [*]')],
  ['Class', fence('mermaid', 'classDiagram\n  class Ferret {\n    +string name\n    +start()\n  }\n  class Lead\n  Ferret <|-- Lead')],
  ['Entities', fence('mermaid', 'erDiagram\n  FERRET ||--o{ MESSAGE : sends\n  MESSAGE { string id\n string text }')],
  ['Gantt', fence('mermaid', 'gantt\n  title A plan\n  dateFormat YYYY-MM-DD\n  section Build\n  First :a1, 2026-11-02, 3d\n  Second :after a1, 2d')],
  ['Pie', fence('mermaid', 'pie title Time\n  "Build" : 45\n  "Test" : 30\n  "Wait" : 25')],
  ['Mind map', fence('mermaid', 'mindmap\n  root((Work))\n    Build\n      Parts\n    Test\n      Phone')],
  ['With steps', fence('mermaid', 'flowchart TB\n  %% @step The phone asks\n  A[Phone] --> B[Machine]\n  %% @step The machine answers\n  B --> C[Answer]')],
  ['With old colours', fence('mermaid', "%%{init: {'theme':'dark'}}%%\nflowchart TD\n  A --> B\n  style A fill:#f96,stroke:#333\n  classDef x fill:#bbf\n  class B x")],
  ['One that is broken', fence('mermaid', 'flowchart TB\n  A[never closed --> B')],
]);

const partsChat = chat('C5', 'parts', [
  ['Terminal', fence('terminal title="run the tests"', '$ bun test\n12 pass\n\u001b[32m0 fail\u001b[0m\n$ git push\nEverything up-to-date')],
  ['Terminal with steps', fence('terminal', '@step Test\n$ bun test\n12 pass\n@step Push\n$ git push\nok')],
  ['File tree', fence('filetree', '@step Before\napp/\n  main.ts\n@step After\napp/\n  main.ts  (changed)\n  util.ts  (new)  # shared helpers\n  old.ts  (removed)\n  ...')],
  ['Editor', fence('editor', "@file src/greet.ts (open)\nexport function greet(name: string) {\n  return 'Hi ' + name;\n}\n@step Add an exclamation mark\n@@ src/greet.ts\n-  return 'Hi ' + name;\n+  return 'Hi ' + name + '!';")],
  ['Tier list', fence('tierlist title="Databases for a small team"', 'S: Postgres (does almost everything), SQLite (no server to run)\nA: MySQL, "Redis, as a cache" (fast, but memory is dear)\nD: A spreadsheet')],
  ['Grid', fence('alignment title="Which task first?"', 'x: low effort .. high effort\ny: high impact .. low impact\nlow effort / high impact "Do first": Fix the typo, Cleanup\nSpeed up the build @ 0.66, 0.2')],
  ['Animation (held as code today)', fence('animation', 'pill router "router"\ngroup s1 "shard 1" layout=column\nrouter -> s1\n@step It sends.\nsend "user 250" router -> s1\n@step It answers.\nsend "ok" s1 -> router')],
  ['Animation in 3D (held as code today)', fence('animation 3d', 'box web "web"\ncylinder db "database"\nweb -> db\n@step One.\nsend "INSERT" web -> db\n@step Two.\nsend "ok" db -> web')],
  ['Tabs (held as code today)', ':::tabs\n\n#### npm\n\nRun `npm install`.\n\n#### pip\n\nRun `pip install`.\n:::\n\nAfter the tabs.'],
  ['Rows that open (held as code today)', ':::accordion\n\n#### Why steps?\n\nOne idea at a time.\n\n#### Why a title?\n\nThe reader sees it.\n:::'],
  ['For people and for agents', ':::human\nThis is for people.\n:::\n\n:::llm\nThis is for another agent.\n:::\n\nPlain again.'],
  ['Chart fence and code walk (held as code today)', `${fence('chart', 'kind: bar\nx: [a, b]\nseries:\n  - name: s\n    data: [1, 2]')}\n\n${fence('codewalk', '@file a.ts\nconst a = 1;\n@step One\nlook here')}`],
  ['A container nobody knows', ':::warning\nOld docs used this.\n:::\n\n:::details Title\nInside.\n:::'],
  ['A part with a mistake', fence('tierlist', 'this is no tier list at all')],
]);

const lottie = JSON.stringify({ v: '5.7.0', fr: 30, ip: 0, op: 60, w: 120, h: 60, layers: [{ ty: 4, ind: 1, ip: 0, op: 60, st: 0, ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: { a: 0, k: [60, 30, 0] }, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } }, shapes: [{ ty: 'rc', d: 1, s: { a: 0, k: [60, 30] }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: 6 } }, { ty: 'fl', c: { a: 0, k: [0.2, 0.5, 0.9, 1] }, o: { a: 0, k: 100 } }] }] });
const pictures = chat('C6', 'pictures', [
  ['A drawing', draw('svg', 'A blue box and a word', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80"><rect width="240" height="80" rx="8" fill="#2563eb"/><text x="120" y="46" text-anchor="middle" font-family="sans-serif" font-size="18" fill="#fff">Drawing</text></svg>')],
  ['A picture in the message', draw('image', 'Coloured stripes', png(160, 90).toString('base64'), 'mime: image/png\n')],
  ['A picture from the folder', draw('image', 'Coloured stripes from a file', '', 'src: @docs/stripes.png\n')],
  ['A Markdown picture (not drawn today)', '![Stripes](docs/stripes.png)\n\n![Far away](https://example.com/a.png)'],
  ['A bar chart', draw('chart', 'Cost for three days', 'kind: bar\nx: [Mon, Tue, Wed]\ny: { format: money }\nseries:\n  - { name: Build, data: [2, 3, 1] }\n  - { name: Test, data: [1, 2, 2] }')],
  ['A line and a pie', `${draw('chart', 'Load over a day', 'kind: line\nx: [6, 9, 12, 15, 18]\nseries:\n  - { name: Load, data: [20, 60, 90, 70, 30] }')}\n\n${draw('chart', 'Shares', 'kind: pie\nx: [Build, Test, Wait]\nseries:\n  - { name: Share, data: [45, 30, 25] }')}`],
  ['A page that stands still', draw('html', 'A small table', '<style>td{padding:4px 8px;border:1px solid #8888}</style><table><tr><td>a</td><td><b>b</b></td></tr></table><details><summary>More</summary>Inside.</details>')],
  ['A page that moves', draw('html', 'A slider and a number', '<style>body{font:16px sans-serif}</style><input id="s" type="range" min="1" max="9" value="4"><b id="n">4</b><script>s.oninput=()=>{n.textContent=s.value}</script>')],
  ['A map', draw('map', 'Two places', 'center: [1.3, 103.8]\nzoom: 10\nmarkers:\n  - { at: [1.3, 103.8], label: One }\n  - { at: [1.35, 103.9], label: Two }')],
  ['A moving picture', draw('lottie', 'A blue box', lottie)],
  ['A block with a mistake', draw('image', 'broken', 'this is not a picture', 'mime: image/png\n')],
]);

const use = (id: string, name: string, input: unknown): OldLine => ({ by: 'raw', content: { role: 'assistant', content: [{ id, input, name, type: 'tool_use' }] }, text: `${name} ${id}` });
const result = (id: string, content: unknown, bad = false): OldLine => ({ by: 'raw', content: { role: 'user', content: [{ content, tool_use_id: id, type: 'tool_result', ...(bad ? { is_error: true } : {}) }] }, text: `result ${id}` });
const session = chat('C7', 'a working day', [
  person('C7-01 · Please look at the build.\n\n- it is **red**\n- see `docs/field-guide.md`'),
  ['I look', 'I start with the log and then the code.'],
  use('t1', 'Bash', { command: 'bun test --timeout 120000', description: 'Run the tests' }),
  result('t1', '12 pass\n1 fail\nerror: expected 1, got 2'),
  use('t2', 'Read', { file_path: 'docs/field-guide.md' }),
  result('t2', '1\t# Field guide\n2\t\n3\tText'),
  use('t3', 'Edit', { file_path: 'src/a.ts', new_string: 'const b = 3;', old_string: 'const b = 2;' }),
  result('t3', 'The file src/a.ts has been updated.'),
  use('t4', 'Bash', { command: 'false' }),
  result('t4', 'Exit code 1', true),
  use('t5', 'TodoWrite', { todos: [{ activeForm: 'Reading', content: 'Read the log', status: 'completed' }, { activeForm: 'Fixing', content: 'Fix it', status: 'in_progress' }] }),
  result('t5', 'ok'),
  ['References', 'Look at @docs/field-guide.md, @docs/field-guide.md:3 and @no/such/file.ts, ask :tal or :nobody, see &F12 and ^A3, use /review or $review, and %terminal:dev. In code: `@docs/field-guide.md`.'],
  person('C7-14 · Here is a picture, 1 < 2 && "quotes"\nsecond line\n\nthird after a gap', [{ source: { data: png(200, 120).toString('base64'), media_type: 'image/png', type: 'base64' }, type: 'image' }]),
  ['The end of the day', '**Done.** The cure is one line.\n\n| Check | Result |\n|---|---|\n| types | ✅ |\n| tests | 13 of 13 |\n\n**Next steps:** none.'],
]);

const odd = chat('C8', 'odd things', [
  ['HTML in a message', 'Text <b>bold?</b> <br> <img src=x onerror=alert(1)> <script>alert(1)</script> &amp; &lt;tag&gt; &copy;\n\n<details><summary>More</summary>\n\nInside **bold**\n\n</details>'],
  ['Links that must not work', '[a](javascript:alert(1)) [b](data:text/html,hi) [c](/settings) [d](#headings) [e](http://example.com) [f](mailto:me@example.com)'],
  ['Mathematics', 'Inline $a^2 + b^2 = c^2$ and money $5 and $6.\n\n$$\n\\int_0^1 x\\,dx = \\frac{1}{2}\n$$\n\n\\(x\\) and \\[y\\]'],
  ['Escapes', '\\*not bold\\* \\# no heading 1\\. no list snake_case_word __init__ 2 * 3 * 4 a_b_c'],
  ['Deep', `${Array.from({ length: 14 }, (_, n) => `${'  '.repeat(n)}- level ${n + 1}`).join('\n')}\n\n${Array.from({ length: 9 }, (_, n) => `${'> '.repeat(n + 1)}quote ${n + 1}`).join('\n')}`],
  ['A cut table and a cut mark', '| a | b |\n|---|---|\n| 1 | **never closed'],
  ['Only a rule and front matter', '---\ntitle: x\n---\n\nText after.'],
  ['60 KB in one message', Array.from({ length: 420 }, (_, n) => `${n % 20 === 0 ? `## Part ${n / 20 + 1}\n\n` : ''}Sentence ${n}. ${'A plain sentence of made-up words, with `code`. '.repeat(3)}`).join('\n\n')],
  ['Over the limit (shown as plain text today)', `**not drawn**\n\n${'A plain sentence of made-up words. '.repeat(9_000)}`],
  ['After it', 'The chat goes on as before.'],
]);

/** 1,200 messages, one in eight with something to draw. */
const long: OldChat = {
  id: 'C9',
  lines: Array.from({ length: 1_200 }, (_, n) => {
    const mark = `C9-${String(n + 1).padStart(4, '0')} ·`;
    if (n % 6 === 0) return person(`${mark} And number ${n}?`);
    const extra = [`\n\n${table(4, 5)}`, `\n\n${fence('ts', `const n = ${n};\nexport { n };`)}`, `\n\n${fence('mermaid', `flowchart TB\n  A${n} --> B${n}`)}`, '\n\n- a\n- b\n  - c'][Math.floor(n / 8) % 4] ?? '';
    return { by: 'agent' as const, text: `${mark} ${'Some made-up words about the work. '.repeat(1 + (n % 6))}${n % 8 === 1 ? extra : ''}` };
  }),
  title: 'a long one',
};

export const OLD_CHATS: readonly OldChat[] = [words, tables, code, diagrams, partsChat, pictures, session, odd, long];

/** The Markdown file for Files: a bit of everything, with a picture beside it. */
export const FIELD_GUIDE = ['# Field guide', ...[words, tables, code, diagrams, partsChat].flatMap(one => [`## Chapter: ${one.title}`, ...one.lines.filter(line => line.by === 'agent' && !line.text.includes('300 lines') && !line.text.includes('never ends')).map(line => line.text.replace(/^C\d-\d+ · (.*)$/mu, '### $1'))]), '## Pictures', '![Stripes](stripes.png)', 'The end of the guide.'].join('\n\n');

/** The lines of a transcript, as Claude Code wrote them on 20 November 2026. */
export const recordsOf = (one: OldChat, conversation: string): string => {
  let last: string | null = null;
  const from = Date.parse('2026-11-20T18:00:00.000Z');
  return one.lines
    .map((line, n) => {
      const uuid = `old-${one.id}-${n}`;
      const message =
        line.by === 'raw'
          ? { ...(line.content as { role: string; content: unknown }), ...((line.content as { role: string }).role === 'assistant' ? { id: `msg-${uuid}`, stop_reason: 'tool_use' } : {}) }
          : line.by === 'person'
            ? { content: [...((line.content as unknown[] | undefined) ?? []), { text: line.text, type: 'text' }], role: 'user' }
            : { content: [{ text: line.text, type: 'text' }], id: `msg-${uuid}`, role: 'assistant', stop_reason: 'end_turn' };
      const record = { message, parentUuid: last, sessionId: conversation, timestamp: new Date(from + n * 40_000).toISOString(), type: message.role, uuid };
      last = uuid;
      return JSON.stringify(record);
    })
    .join('\n')
    .concat('\n');
};
