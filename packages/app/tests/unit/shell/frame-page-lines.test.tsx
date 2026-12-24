import { afterEach, expect, test } from 'bun:test';
import { forgetPageLines, pageLines } from '../../../src/ui/page-line-store.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, settle } from './frame-fixtures.tsx';

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  forgetPageLines();
});

const drawn = (): (string | null)[] =>
  [...document.querySelectorAll('[data-page-line-words]')].map(words => words.textContent);

test('the frame says what came of an act on every page, and stops when its machine is unpaired or refuses this device', async () => {
  const app = await bootApp({ surfaces: [], machines: ['d1', 'd2', 'd3'], path: '/d/d1' });
  view = app.view;
  await interact(() => {
    for (const daemon of ['d1', 'd2'])
      pageLines.say(
        { daemon, ferret: 'a1', act: 'stop' },
        { kind: 'refused', name: 'zoe', says: ' was not stopped: no.' },
      );
  });
  expect(drawn()).toEqual(['On d2-host: zoe was not stopped: no.', 'zoe was not stopped: no.']);
  app.runtime.isRefused = id => id === 'd3';
  await interact(() => {
    pageLines.say(
      { daemon: 'd3', ferret: 'a1', act: 'stop' },
      { kind: 'refused', name: 'zoe', says: ' was not stopped.' },
    );
  });
  expect(drawn()).toHaveLength(2);
  await interact(() => void app.runtime.daemons.remove('d2'));
  await settle();
  expect(drawn()).toEqual(['zoe was not stopped: no.']);
});
