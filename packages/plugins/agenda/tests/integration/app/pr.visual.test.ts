import { it } from 'bun:test';
import { visualScene } from '@ferretry/app/testing/browser';
const scene = visualScene({ entry: 'fixtures/places-scene.tsx', from: import.meta.dir, shots: 'INBOX' });
it('p', () => scene.open({ width: 1280, scheme: 'light' }, async (page, run) => {
  page.on('console', m => console.log('PRB console ' + m.text().slice(0, 300))); page.on('pageerror', e => console.log('PRB err ' + e.message.slice(0, 400)));
  await run.goto('/?theme=watercolour-light&style=paint&item=1'); await page.waitForTimeout(3000);
  console.log('PRB ' + (await page.evaluate(() => document.body.innerHTML.slice(0, 1500))).replaceAll('\n', ' '));
}));
