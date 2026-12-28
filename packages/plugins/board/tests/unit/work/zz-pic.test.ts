import { expect, it } from 'bun:test';
import { pictureLines } from '../../../contract/index.ts';
import { readDesignFolder } from '../../../cli/lib/design-folder.ts';
import type { TaskId } from '../../../contract/index.ts';
import { boardTask } from '../../support/board.ts';
import { designWorld, PNG, shaOf } from '../../support/design-world.ts';
import { TOPIC } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';
const F1 = 'F1' as TaskId; const LEAD = { kind: 'ferret', ferret: 'lead' } as const; const B = String.fromCharCode(96); const F = B.repeat(3);
const made = () => designWorld([boardTask({ askedBy: 'person', work: { kind: 'make', stage: 'discovery', triage: triage({ size: 'large', clarity: clarity({ approachKnown: false }), discovery: ['survey'] }), topic: TOPIC, discovery: { outcome: null, assumptions: [] } } })]);
const NO: Record<string, string> = {
  inline: '![a](pictures/x.svg)', title: '![a](pictures/x.svg "the plan")', pointy: '![a](<pictures/x.svg>)', empty: '![](pictures/x.svg)', outside: '![a](https://example.test/x.png)', data: '![a](data:image/png;base64,AAAA)',
  reference: '![a][b]\n\n[b]: pictures/x.svg', shortReference: '![b]\n\n[b]: pictures/x.svg', collapsed: '![b][]\n\n[b]: pictures/x.svg', twoLines: '![a\nb](pictures/x.svg)', inLink: '[![a](pictures/x.svg)](https://example.test)', inList: '- one\n  - ![a](pictures/x.svg)', inQuote: '> ![a](pictures/x.svg)', inTable: '| a |\n| - |\n| ![a](pictures/x.svg) |', brackets: '![a [b] c](pictures/x.svg)',
  img: '<img src="pictures/x.svg">', bareImg: '<img src=pictures/x.svg>', bigImg: '<IMG SRC="pictures/x.svg"/>', twoLineImg: '<img\n  alt="a"\n  src="pictures/x.svg">', imgLater: '<p>words <img alt=">" src="pictures/x.svg"></p>', picture: '<picture><source srcset="pictures/x.svg"></picture>', svg: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
  afterCode: B + 'code' + B + ' ![a](pictures/x.svg)', afterBlock: F + '\ncode\n' + F + '\n![a](pictures/x.svg)', openSpan: 'a lone ' + B + ' and ![a](pictures/x.svg)',
};
const YES: Record<string, string> = {
  words: 'only words', mermaid: F + 'mermaid\nflowchart TD\n a --> b\n' + F, render: F + 'fy-render\ntype: svg\n---\n<svg><image href="a.png"/></svg>\n' + F, quoted: F + 'md\n![a](pictures/x.svg)\n<img src="x.png">\n' + F, tilde: '~~~\n![a](pictures/x.svg)\n~~~', span: 'write ' + B + '![a](pictures/x.svg)' + B + ' for a picture', spanTag: 'the tag ' + B + '<img>' + B, link: 'see [the plan](https://example.test/plan.png)', bang: 'Look! [the plan](https://example.test/plan.html)', bang2: 'wait!! (really) [x] done', images: 'The imgs folder and a < b > c', escaped: 'a \\![a](https://example.test/x.png)',
};
const folder = (body: string) => { const text = '# Rain\n\n' + body + '\n'; const got = readDesignFolder([{ path: 'rain.md', bytes: Buffer.byteLength(text) }, { path: 'pictures/x.svg', bytes: 40 }].slice(0, body.includes('pictures/x.svg') ? 2 : 1), new Map([['rain.md', text]]), F1); const lines = pictureLines(text); if (lines.length > 0) console.log("LINES", JSON.stringify(body.slice(0, 40)), lines.join()); return { ...got, faults: lines.map(String) }; };
const daemon = async (body: string): Promise<string> => { const w = made(); try { await w.hand(F1, { rain: '# Rain\n\n' + body + '\n' }, LEAD); return 'taken ' + String((await w.designs.rows(F1)).length); } catch (error) { return 'refused ' + String((await w.designs.rows(F1)).length) + ' ' + String((error as Error).message).slice(0, 170); } };
it('destany: a picture never comes in', async () => {
  const wrong: string[] = [];
  for (const [name, body] of Object.entries(NO)) { const cli = folder(body).faults; const got = await daemon(body); console.log('NO', name, '| fy', cli.length === 0 ? 'TAKES' : 'refuses', '| daemon', got.split(' ').slice(0, 2).join(' ')); if (cli.length === 0) wrong.push('fy ' + name); if (!got.startsWith('refused 0')) wrong.push('daemon ' + name); if (name === 'inline') console.log('WORDS fy', cli.join(' / ').slice(0, 260), '| daemon', got.slice(0, 260)); }
  console.log('NO wrong', wrong.length, JSON.stringify(wrong)); expect(wrong).toEqual([]);
});
it('destany: what is no picture goes', async () => {
  const wrong: string[] = [];
  for (const [name, body] of Object.entries(YES)) { const cli = folder(body).faults; const got = await daemon(body); if (cli.length > 0) wrong.push('fy ' + name + ': ' + cli.join('/')); if (!got.startsWith('taken 1')) wrong.push('daemon ' + name + ': ' + got); }
  console.log('YES wrong', wrong.length, JSON.stringify(wrong).slice(0, 700)); expect(wrong).toEqual([]);
});
it('destany: a picture file alone, straight to the daemon, also as a draft', async () => {
  for (const draft of [undefined, true] as const) {
    const w = made(); const content = await w.send(F1, { rain: '# Rain\n\nwords\n' }, LEAD); const sha = shaOf(PNG);
    const kept = await w.service.keepPart(F1, sha, { kind: 'picture', base64: Buffer.from(PNG).toString('base64') } as never, LEAD).then(() => 'kept', (error: unknown) => 'part refused ' + String((error as Error).message).slice(0, 90));
    const got = await w.service.hand(F1, { content: { ...content, pictures: [{ path: 'pictures/x.png', sha, bytes: PNG.byteLength, type: 'png' }] }, ...(draft === undefined ? {} : { draft }) } as never, LEAD).then(() => 'TAKEN', (error: unknown) => 'refused ' + String((error as Error).message).slice(0, 170));
    console.log('FILE draft', String(draft), '|', kept, '|', got, '| versions', (await w.designs.rows(F1)).length); expect(got).toStartWith('refused'); expect(await w.designs.rows(F1)).toHaveLength(0);
  }
  const alone = readDesignFolder([{ path: 'rain.md', bytes: 20 }, { path: 'pictures/x.svg', bytes: 40 }], new Map([['rain.md', '# Rain\n\nwords\n']]), F1); console.log('FILE nobody names, fy:', JSON.stringify([alone.faults, alone.warnings]));
});
