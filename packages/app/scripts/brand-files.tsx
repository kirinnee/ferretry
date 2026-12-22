/**
 * THE BRAND FILES, as text: every svg the repo ships of the logo (the favicon, the app icons, the notification badge, the
 * `docs/brand` set), written from the SAME drawings the app draws (`src/ui/ferret/marks.tsx`), so the logo in a header, a tab
 * and a phone's home screen cannot drift apart. `scripts/local/gen-brand.ts` writes these files and renders the PNGs;
 * `tests/unit/brand-files.test.tsx` fails when a committed svg differs from what this file makes.
 *
 * Each function returns the file's whole text (no trailing newline). Nothing here reads the disk or a clock.
 */
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { INK } from '../src/ui/ferret/palette.ts';
import { Head64Art, HeadMark, type MarkSize, MonoMark } from '../src/ui/ferret/marks.tsx';
import { LANDING_DIR, landingSvgFiles } from './ferret-pictures.tsx';

const XMLNS = 'http://www.w3.org/2000/svg';

const svg = (
  viewBox: string,
  children: ReactNode,
  extra: { readonly label?: string; readonly width?: number; readonly height?: number } = {},
): string =>
  renderToStaticMarkup(
    <svg
      aria-label={extra.label}
      height={extra.height}
      role={extra.label === undefined ? undefined : 'img'}
      viewBox={viewBox}
      width={extra.width}
      xmlns={XMLNS}
    >
      {children}
    </svg>,
  );

/** The paper colour behind the app icon, and the sky-blue wash across the bottom of it. */
const PAPER = '#dfe9ee';
const WASH = INK.chest;

export const headMarkSvg = (size: MarkSize): string => svg(`0 0 ${size} ${size}`, <HeadMark size={size} />);

/**
 * The 32 px head as a module, for the pages the daemon and `fy` write themselves: they load nothing, so the drawing is in the page.
 * The small drawing on purpose: `fy pair --open`'s whole page has a 4,096 character bound (`PAIRING_REDIRECT_PAGE_MAX_CHARS`).
 */
export const ferretMarkModule = (): string =>
  [
    '/** The ferret mark, decorative. Written by `scripts/local/gen-brand.ts`: do not edit. Its place sizes it. */',
    'export const FERRET_MARK_SVG: string =',
    `  '${headMarkSvg(32).replace('<svg ', '<svg aria-hidden="true" ')}';`,
  ].join('\n');

/** The one-colour mark. It paints with `currentColor`, so a viewer that has no text colour shows it black. */
export const monoMarkSvg = (): string => svg('0 0 64 64', <MonoMark />);

/** The tab icon: the 32 px head. */
export const faviconSvg = (): string => headMarkSvg(32);

/** Android paints a notification badge from the alpha alone, so this is white on nothing, with the face cut out. */
export const badgeSvg = (): string =>
  svg(
    '0 0 32 32',
    <>
      <path
        d="M6.4 2.6C8 2.6 9.5 3.3 10.5 4.4C12.2 3.9 14 3.7 16 3.7C18 3.7 19.8 3.9 21.5 4.4C22.5 3.3 24 2.6 25.6 2.6C28.7 2.6 31.2 5.1 31.2 8.2C31.2 10.2 30.2 11.8 28.9 12.8C29.6 14.2 30 15.7 30 17.3C30 24 23 28.5 16 28.5C9 28.5 2 24 2 17.3C2 15.7 2.4 14.2 3.1 12.8C1.8 11.8 0.8 10.2 0.8 8.2C0.8 5.1 3.3 2.6 6.4 2.6ZM16 13C14 13 13 10.8 10.2 10.8C7.2 10.8 4.8 14.4 4.8 17.2C4.8 19.8 7 21 9.2 21C11.7 21 12.5 18 16 18C19.5 18 20.3 21 22.8 21C25 21 27.2 19.8 27.2 17.2C27.2 14.4 24.8 10.8 21.8 10.8C19 10.8 18 13 16 13ZM13 21C13 19.8 19 19.8 19 21C19 22.4 17 23.8 16 23.8C15 23.8 13 22.4 13 21Z"
        fill="#fff"
        fillRule="evenodd"
      />
      <circle cx="10" cy="16" r="2.3" fill="#fff" />
      <circle cx="22" cy="16" r="2.3" fill="#fff" />
    </>,
  );

/** The maskable icon (a square the phone crops): a paper field and the whole head inside the 80 % safe circle. */
export const maskableSvg = (): string =>
  svg(
    '0 0 512 512',
    <>
      <rect fill={PAPER} height="512" width="512" />
      <path d="M-20 300C60 250 120 330 220 300C330 268 420 330 540 280V540H-20Z" fill={WASH} opacity=".55" />
      <Head64Art scale={0.61} x={-56} y={56} />
    </>,
  );

/** The app icon, for places that show it as it is: a rounded tile. */
export const appIconSvg = (): string =>
  svg(
    '0 0 512 512',
    <>
      <rect fill={PAPER} height="512" rx="112" width="512" />
      <clipPath id="c">
        <rect height="512" rx="112" width="512" />
      </clipPath>
      <path
        clipPath="url(#c)"
        d="M-20 320C60 270 120 350 220 320C330 288 420 350 540 300V540H-20Z"
        fill={WASH}
        opacity=".55"
      />
      <Head64Art scale={0.83} x={-168} y={-9} />
    </>,
  );

/** FERRETRY, drawn as strokes (no font): the letters' own geometry, one path each. */
const LETTERS: readonly (readonly [number, string])[] = [
  [0, 'M 5 0 V 100 M 0 5 H 60.76 M 0 47 H 46.178'],
  [94.76, 'M 5 0 V 100 M 0 5 H 60.76 M 0 47 H 48.608 M 0 95 H 60.76'],
  [189.52, 'M 5 0 V 100 M 0 5 H 37.68 A 22 22 0 0 1 37.68 49 H 0 M 29.753 49 L 59.68 100'],
  [288.2, 'M 5 0 V 100 M 0 5 H 37.68 A 22 22 0 0 1 37.68 49 H 0 M 29.753 49 L 59.68 100'],
  [386.88, 'M 5 0 V 100 M 0 5 H 60.76 M 0 47 H 48.608 M 0 95 H 60.76'],
  [481.64, 'M 0 5 H 64.68 M 32.34 0 V 100'],
  [580.32, 'M 5 0 V 100 M 0 5 H 37.68 A 22 22 0 0 1 37.68 49 H 0 M 29.753 49 L 59.68 100'],
  [679, 'M 5 0 L 33.32 46 L 61.64 0 M 33.32 41 V 100'],
];

/** The head and the name side by side. The letters are ink on the light one, light on the dark one. */
export const wordmarkSvg = (mode: 'light' | 'dark'): string => {
  const ink = mode === 'light' ? '#17171b' : '#f2f2f4';
  return svg(
    '0 0 947.64 160',
    <>
      <title>Ferretry</title>
      <g transform="translate(20 20) scale(1.875)">
        <HeadMark size={64} />
      </g>
      <g
        fill="none"
        stroke={ink}
        strokeLinecap="butt"
        strokeLinejoin="miter"
        strokeWidth="10"
        transform="translate(182 30)"
      >
        {LETTERS.map(([x, d]) => (
          <path d={d} key={x} transform={`translate(${x} 0)`} />
        ))}
      </g>
    </>,
    { height: 160, label: 'Ferretry', width: 947.64 },
  );
};

/** Every svg file the repo commits (and the one module that holds the mark as text), by path from the repo root. The test and the generator both walk this list. */
export const SVG_FILES: Readonly<Record<string, () => string>> = {
  'packages/app/public/icons/favicon.svg': faviconSvg,
  'packages/std/src/ferret-mark.ts': ferretMarkModule,
  'docs/brand/mark-64.svg': () => headMarkSvg(64),
  'docs/brand/mark-32.svg': () => headMarkSvg(32),
  'docs/brand/mark-16.svg': () => headMarkSvg(16),
  'docs/brand/mark-mono.svg': monoMarkSvg,
  'docs/brand/badge.svg': badgeSvg,
  'docs/brand/maskable.svg': maskableSvg,
  'docs/brand/app-icon.svg': appIconSvg,
  'docs/brand/wordmark.svg': () => wordmarkSvg('light'),
  'docs/brand/wordmark-dark.svg': () => wordmarkSvg('dark'),
  // The landing page: its brand mark and every ferret picture it shows (`ferret-pictures.tsx`).
  [`${LANDING_DIR}/mark.svg`]: () => headMarkSvg(64),
  ...landingSvgFiles(),
};
