import { describe, it } from 'bun:test';
import { settled, visualScene } from '@ferretry/app/testing/browser';

const scene = visualScene({ entry: 'fixtures/group-scene.tsx', from: import.meta.dir, shots: 'GROUPPIC' });

describe('the inbox row of a lead with three helpers waiting', () => {
  it('draws at 390', () =>
    scene.open({ width: 390, scheme: 'light' }, async (page, run) => {
      await run.goto('/?theme=studio-light&place=requests');
      await new Promise(resolve => setTimeout(resolve, 2500));
      console.log('BODYTEXT', JSON.stringify(await page.evaluate(() => document.body.innerText)).slice(0, 1500));
      console.log('ERRORS', JSON.stringify(run.errors).slice(0, 800));
      await settled(page);
      await run.shot(page, 'group-390-requests', { fullPage: true });
    }));
});
