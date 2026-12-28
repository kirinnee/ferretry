/** Settings › This device › "Picture in Browser": three choices with a short line each, kept on this device, Automatic until chosen otherwise. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, type Mounted, must } from '@ferretry/app/testing';
import { BrowserPicturePanel } from '../../../app/features/settings/browser-picture-panel.tsx';
import { pictureChoice } from '../../../app/lib/picture-choice.ts';

ensureDom();

let mounted: Mounted | undefined;
beforeEach(() => {
  localStorage.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('the Picture in Browser row', () => {
  it('offers Automatic, Sharp and Save data with a line each, on Automatic until chosen otherwise', async () => {
    mounted = await mount(<BrowserPicturePanel />);
    const group = must(
      mounted.container.querySelector('[role="radiogroup"][aria-label="Picture in Browser"]'),
      'the choices',
    );
    expect([...group.querySelectorAll('label')].map(label => label.textContent)).toEqual([
      'Automatic',
      'Sharp',
      'Save data',
    ]);
    expect(group.querySelector<HTMLInputElement>('input[value="automatic"]')?.checked).toBe(true);
    const notes = must(mounted.container.querySelector('[data-browser-picture-notes]'), 'the lines');
    expect(notes.querySelectorAll('li')).toHaveLength(3);
    expect(notes.textContent).toContain('5 pictures a second');
  });

  it('keeps the choice on this device', async () => {
    mounted = await mount(<BrowserPicturePanel />);
    await interact(() => mounted?.container.querySelector<HTMLInputElement>('input[value="save"]')?.click());
    expect(pictureChoice.read()).toBe('save');
  });

  it('takes Automatic for a stored value that is not a choice any more', () => {
    localStorage.setItem(pictureChoice.key, 'smooth');
    expect(pictureChoice.read()).toBe('automatic');
  });
});
