/** THROWAWAY (pictures only, never in a PR): five Claude frames through the REAL pane reader, then the REAL card, in Chrome. Made-up values. */
import { expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import { parsePermissionPrompt } from '../../../daemon/lib/pane/permission-prompt.ts';

setDefaultTimeout(120_000);
const scene = visualScene({ entry: 'fixtures/zz-card-pictures-scene.tsx', from: import.meta.dir, shots: 'FRAMES' });
const bar = (n: number) => '─'.repeat(n);
const dashes = (n: number) => '╌'.repeat(n);
const TIP_A = ' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below';

// (1) 2.1.281 frame in a 45-column pane: the Tip broken over two rows, a real command under it.
const frame1 = [
  '● Working on it', '', bar(45), ' Bash command',
  ' Tip: auto mode handles these prompts for', ' you — choose "switch to auto mode" below', '',
  '   echo made-up-text >> notes.txt', '', ' This command requires approval', '', ' Do you want to proceed?',
  ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: echo made-up-text', '   3. No', '', ' Esc to cancel · Tab to amend',
].join('\n');
// (2) the same layout, 100 columns, with the auto-mode row.
const frame2 = [
  '● Working on it', '', bar(100), ' Bash command', TIP_A, '',
  '   echo made-up-text >> notes.txt', '', ' This command requires approval', '', ' Do you want to proceed?',
  ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: echo made-up-text',
  '   3. Yes, and switch to auto mode · auto mode handles these prompts for you', '   4. No', '', ' Esc to cancel · Tab to amend',
].join('\n');
// (3) 2.1.353: description, fence, command, fence, the harness's reason, question.
const frame3 = [
  '● Working on it', '', bar(100), ' Bash command', ' Write one line to the demo file', dashes(100),
  ' echo made-up-text >> notes.txt', dashes(100), '',
  ' Rule Bash(echo *) from command line arguments overrides auto mode.', ' /permissions to let auto mode decide', '',
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' tab to amend · esc to cancel',
].join('\n');
// (4) 2.1.353, 12 rows behind the gutter, 383 characters.
const rows = Array.from({ length: 12 }, (_, index) => `echo made-up-ln-${String(index + 1).padStart(2, '0')} >> notes.txt`);
const command4 = rows.join('\n');
const frame4 = [
  '● Working on it', '', bar(100), ' Bash command', ' Append twelve made-up lines', dashes(100),
  ...rows.map(row => ` │ ${row}`), dashes(100), '', ' Do you want to proceed?', ' ❯ 1. Yes',
  '   2. Yes, and don’t ask again for echo made-up-ln-01 * commands in /work/project', '   3. No', '', ' tab to amend · esc to cancel',
].join('\n');
// (5) a title the reader does not know.
const frame5 = [
  '● Working on it', '', bar(100), ' PowerShell command', ' Say ok', dashes(100), ' Get-Date', dashes(100), '',
  ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend',
].join('\n');

const CASES = [
  ['1-tip-wrapped', frame1], ['2-auto-mode', frame2], ['3-agent-says', frame3], ['4-many-lines', frame4], ['5-unknown-kind', frame5],
] as const;
const report: unknown[] = [];

const take = (name: string, frame: string, width: number, scheme: 'light' | 'dark', look: 'studio' | 'paint', window: boolean) =>
  it(`${name} ${width} ${scheme} ${look}`, () => {
    const request = parsePermissionPrompt(frame);
    expect(request, 'the real reader read a question').toBeDefined();
    return scene.open({ width, scheme, height: width === 390 ? 844 : 800 }, async (page, run) => {
      await page.addInitScript(value => ((window as unknown as { __REQUEST__: unknown }).__REQUEST__ = value), request);
      await run.goto(`/?theme=studio-${scheme}&look=${look}&card=1`);
      await page.waitForSelector('[data-permission-request]');
      await settled(page);
      const read = await page.evaluate(() => {
        const card = document.querySelector('[data-permission-request]') as HTMLElement;
        const at = card.getBoundingClientRect();
        const buttons = [...card.querySelectorAll('button')].map(b => {
          const box = b.getBoundingClientRect();
          return { text: b.textContent, top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right) };
        });
        return {
          style: document.documentElement.dataset.style ?? null, palette: document.documentElement.dataset.palette ?? null,
          window: [window.innerWidth, window.innerHeight], sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          card: { top: Math.round(at.top), bottom: Math.round(at.bottom), left: Math.round(at.left), right: Math.round(at.right) },
          paragraphs: [...card.querySelectorAll('p')].map(p => (p as HTMLElement).innerText),
          code: [...card.querySelectorAll('code,pre')].map(c => (c as HTMLElement).innerText),
          buttons, buttonsInView: buttons.every(b => b.bottom <= window.innerHeight),
        };
      });
      report.push({ name, width, scheme, look, request, ...read });
      const bottom = await page.evaluate(() => Math.ceil((document.querySelector('[data-frame]') as HTMLElement).getBoundingClientRect().bottom) + 16);
      await run.shot(page, `${name}-${width}-${scheme}-${look}`, window ? {} : { clip: { x: 0, y: 0, width, height: bottom } });
      const dir = process.env.FY_FRAMES_SHOTS_DIR ?? '';
      if (dir !== '') { await mkdir(dir, { recursive: true }); await writeFile(`${dir}/report.json`, JSON.stringify(report, null, 1)); }
      expect(run.errors).toEqual([]);
      expect(read.sideways).toBeLessThanOrEqual(0);
    });
  });

for (const [name, frame] of CASES) {
  for (const scheme of ['light', 'dark'] as const) take(name, frame, 390, scheme, 'studio', name === '4-many-lines');
  for (const scheme of ['light', 'dark'] as const) take(name, frame, 390, scheme, 'paint', name === '4-many-lines');
}
take('4-many-lines', frame4, 1280, 'dark', 'studio', true);
take('4-many-lines', frame4, 1280, 'dark', 'paint', true);
it('the 12-row command is near but under the limit', () => {
  expect(command4.length).toBe(383);
  expect(command4.length).toBeLessThan(399);
});
