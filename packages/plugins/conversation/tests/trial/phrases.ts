import { parse, llmView } from '../../node_modules/durian-hypermedia/src/index.ts';
/** Ordinary sentences of a chat: what each becomes. Tags of the drawn text only, so the two versions can be laid side by side. */
const T = '```';
const all = ['It costs $5 and $6.', 'Set $HOME and $PATH first.', 'Use $x and $y here', 'From $10-$20 a day', 'US$5, then $3,000 more', 'The skill $review and $summary run', 'a $b$ c', '$a^2$', 'echo $(date) and $(pwd)', '$$\nx^2\n$$', '\\(x\\) and \\[y\\]', '==marked== text', 'H~2~O and x^2^', '++in++ and --out--', '[[wiki link]]', '[^1] alone', '[@smith2020] says', '@docs/a.ts and :tal and &F12 and ^A3', ':ref[a](b)', ':spark[1,2,3]', '{spark: 1 2 3}', '`spark 1 2 3`', '[1 2 3]{.spark}', '*[HTML]: words\n\nHTML here', 'Term\n: its meaning', ':::note\nhi\n:::', ':::columns\na\n:::', ':::glossary\na: b\n:::', '> **Note:** a callout', '> [!NOTE]\n> hi', '![Alt](docs/a.png)', '![Alt](https://example.com/a.png)', '![Clip](a.mp4)', '[a](/settings)', '<b>x</b>', '<br>', ':smile: and :+1:', '(c) (tm) -- --- ... "quotes" \'single\'', 'https://example.com/a_b_c', 'www.example.com', 'a@b.co', '- [x] done', '| a | b |\n|---|---|\n| 1 | 2 |', '| a | b |\n|:--|--:|\n| x | $5 |\n| y | $6 |', '# H {#id}', '# H\n\n## H', '---\ntitle: x\n---\nText', `${T}ts {1,3}\na\n${T}`, `${T}diff\n-a\n+b\n${T}`, `${T}svg\n<svg viewBox="0 0 1 1"></svg>\n${T}`, `${T}http\nGET / HTTP/1.1\nHost: a\n${T}`, `${T}log\n10:00 INFO started\n10:01 ERROR no\n${T}`, `${T}map\na -> b\n${T}`, `${T}state\nopen -> closed\n${T}`, `${T}graph\na -> b\n${T}`, `${T}math\nx^2\n${T}`, `${T}class\nA\n${T}`, `${T}timeline\n2020: a\n${T}`, `${T}calendar\nMon\n${T}`, `${T}video\na.mp4\n${T}`];
for (const text of all) {
  try {
    const doc = parse(text) as unknown as { blocks: Record<string, unknown>[]; problems?: { message: string }[] };
    const shown = doc.blocks.map(b => `${String(b.type)} ${JSON.stringify(b, (k, v) => (k === 'line' || k === 'lines' || k === 'source' || k === 'src' ? undefined : v)).slice(0, 420)}`).join(' | ');
    console.log(`PHRASE ${JSON.stringify(text).slice(0, 70)} => ${shown} ## ${(doc.problems ?? []).map(p => p.message).join(' / ').slice(0, 200)}`);
  } catch (error) { console.log(`PHRASE ${JSON.stringify(text).slice(0, 70)} => THREW ${String(error).slice(0, 200)}`); }
}
void llmView;
