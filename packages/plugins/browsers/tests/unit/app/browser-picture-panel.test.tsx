/** Settings › This device › "Picture in Browser": four choices with a short line each, kept on this device, Automatic until chosen otherwise. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, type Mounted, must } from '@ferretry/app/testing';
import { BrowserPicturePanel } from '../../../app/features/settings/browser-picture-panel.tsx';
import { PICTURE_CHOICE_WORDS, PICTURE_CHOICES, pictureChoice } from '../../../app/lib/picture-choice.ts';

ensureDom();

let mounted: Mounted | undefined;
beforeEach(() => {
  localStorage.clear();
  pictureChoice.write('automatic');
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

describe('the Picture in Browser row', () => {
  it('offers Automatic, Sharp, Smooth and Save data with a line each, on Automatic until chosen otherwise', async () => {
    mounted = await mount(<BrowserPicturePanel />);
    const group = must(
      mounted.container.querySelector('[role="radiogroup"][aria-label="Picture in Browser"]'),
      'the choices',
    );
    expect([...group.querySelectorAll('label')].map(label => label.textContent)).toEqual([
      'Automatic',
      'Sharp',
      'Smooth',
      'Save data',
    ]);
    expect(group.querySelector<HTMLInputElement>('input[value="automatic"]')?.checked).toBe(true);
    expect(mounted.container.textContent).toContain('Changes at once on an open page');
  });

  it('keeps the choice on this device', async () => {
    pictureChoice.write('automatic');
    mounted = await mount(<BrowserPicturePanel />);
    await interact(() => mounted?.container.querySelector<HTMLInputElement>('input[value="save"]')?.click());
    expect(pictureChoice.read()).toBe('save');
  });

  it('takes Automatic for a stored value that is not a choice any more', () => {
    expect(pictureChoice.parse('smooth')).toBe('automatic');
    expect(pictureChoice.parse(null)).toBe('automatic');
    expect(PICTURE_CHOICES.map(id => PICTURE_CHOICE_WORDS[id].line.length > 0)).toEqual([true, true, true, true]);
    expect(PICTURE_CHOICE_WORDS.smooth.line).toBe('Up to 30 pictures a second at home, 15 on the way.');
  });
});
