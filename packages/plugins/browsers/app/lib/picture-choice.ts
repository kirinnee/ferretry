/**
 * "PICTURE IN BROWSER": the one choice of this device for how the browser tab is drawn, kept in this browser (never daemon data).
 * The choices are named for what a person wants, not for numbers; the pictures a second each comes to is decided on the live way
 * (`contract/wire/picture-wish.ts`).
 */
import { devicePreference } from '@ferretry/app';
import type { PictureMode } from '../../contract/wire/picture-wish.ts';

export const PICTURE_CHOICES = ['automatic', 'sharp', 'smooth', 'save'] as const satisfies readonly PictureMode[];
export type PictureChoice = (typeof PICTURE_CHOICES)[number];

export const pictureChoice = devicePreference<PictureChoice>('ferretry.browser.picture', PICTURE_CHOICES, 'automatic');

/** What each choice says to a person, one short line each. */
export const PICTURE_CHOICE_WORDS: Readonly<Record<PictureChoice, { readonly label: string; readonly line: string }>> =
  {
    automatic: {
      label: 'Automatic',
      line: 'The crisp picture when the page is still, up to 15 pictures a second while it moves, fewer when your connection is slow.',
    },
    sharp: {
      label: 'Sharp',
      line: 'At home the picture is crisp also while the page moves, with fewer pictures a second and up to five times the data. On the way it is crisp when the page stands still.',
    },
    smooth: { label: 'Smooth', line: 'Up to 30 pictures a second at home, 15 on the way.' },
    save: { label: 'Save data', line: 'Up to 5 pictures a second while it moves, and the crisp one when it stops.' },
  };
