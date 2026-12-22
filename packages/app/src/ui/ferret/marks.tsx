/**
 * The small drawings: the head alone, redrawn for 64, 32 and 16 px (the same head, with fewer details and heavier
 * lines as the room shrinks) and one in a single colour. They are the logo (`BrandMark`) and the app icons, and the
 * generator script (`scripts/local/gen-brand.ts`) renders the icon files from these very elements, so a tab, a header
 * and a phone's home screen can never be two slightly different ferrets.
 *
 * The 64 px drawing is the big head with the paper and the sheen taken off and every line made heavier; the 32 and
 * 16 px ones are redrawn on their own grid (no mouth line or cheeks at 32; whole pixels at 16).
 */
import type { ReactNode } from 'react';
import * as H from './head-shapes.ts';
import { Mirror } from './mirror.tsx';
import { INK } from './palette.ts';

export type MarkSize = 16 | 32 | 64;

/** Which drawing a box of `px` pixels gets. */
export const markSizeFor = (px: number): MarkSize => (px <= 16 ? 16 : px <= 32 ? 32 : 64);

const HEAD_FLAT =
  'M391 135.5C430 119 470 110.8 511.5 110.8C553 110.8 593 119 632 135.5L664 178L708 229L735 275C749 300 753 322 752 342C750 380 733 408 705 432L686 448C661 467 633 488 605 502C573 518 541 530 511.5 530C482 530 450 518 418 502C390 488 362 467 337 448L318 432C290 408 273 380 271 342C270 322 274 300 288 275L315 229L359 178Z';
const JAW_FLAT =
  'M271 342C275 380 292 408 318 432L337 448C362 467 390 488 418 502C450 518 482 530 511.5 530C541 530 573 518 605 502C633 488 661 467 686 448L705 432C733 408 750 380 752 342L700 380H320Z';
const HEAD_LINE =
  'M391 135.5C430 119 470 110.8 511.5 110.8C553 110.8 593 119 632 135.5M288 275C274 300 270 322 271 342C273 380 290 408 318 432L337 448C362 467 390 488 418 502C450 518 482 530 511.5 530C541 530 573 518 605 502C633 488 661 467 686 448L705 432C733 408 750 380 752 342C753 322 749 300 735 275';
const NOSE_FLAT =
  'M511.5 350C486 350 468 358 468 372C468 387 492 405 511.5 407C531 405 555 387 555 372C555 358 537 350 511.5 350Z';
const MOUTH_FLAT =
  'M511.5 400V420M436 412C446 430 462 436 478 436C494 436 505 429 511.5 420C518 429 529 436 545 436C561 436 577 430 587 412';

/** The head at 64 px, in the picture's own units: place it with `translate` and `scale`. */
export function Head64Art({ x, y, scale }: { readonly x: number; readonly y: number; readonly scale: number }) {
  const twin = (children: ReactNode) => (
    <>
      {children}
      <Mirror>{children}</Mirror>
    </>
  );
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`}>
      {twin(
        <>
          <path d={H.EAR_FILL} fill={INK.fur} stroke={INK.navy} strokeWidth="20" strokeLinejoin="round" />
          <path d={H.EAR_INNER} fill={INK.gold} />
        </>,
      )}
      <path d={HEAD_FLAT} fill={INK.fur} />
      <path d={JAW_FLAT} fill={INK.deep} />
      <path d={HEAD_LINE} fill="none" stroke={INK.navy} strokeWidth="20" strokeLinecap="round" />
      <path d={H.FACE_SHADE} fill={INK.cream} />
      <path d={H.MASK_BAND} fill={INK.mask} />
      {twin(
        <>
          <ellipse cx="409" cy="304" rx="33" ry="39" fill={INK.ink} />
          <ellipse cx="409" cy="309" rx="26" ry="30" fill="#eda436" />
          <ellipse cx="413" cy="302" rx="19" ry="24" fill={INK.ink} />
          <circle cx="418" cy="289" r="12" fill={INK.white} />
          <ellipse cx="358" cy="372" rx="34" ry="24" fill={INK.blush} />
        </>,
      )}
      <path d={NOSE_FLAT} fill={INK.ink} />
      <path d={MOUTH_FLAT} fill="none" stroke={INK.ink} strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

function Pair32({ children }: { readonly children: ReactNode }) {
  return (
    <>
      {children}
      <g transform="translate(32 0) scale(-1 1)">{children}</g>
    </>
  );
}

function Pair16({ children }: { readonly children: ReactNode }) {
  return (
    <>
      {children}
      <g transform="translate(16 0) scale(-1 1)">{children}</g>
    </>
  );
}

/** The 32 px head, redrawn on the 32 grid: brow, mask, eyes, nose. */
function Head32() {
  return (
    <>
      <Pair32>
        <circle cx="6.4" cy="8.2" r="5.6" fill={INK.navy} />
        <circle cx="6.4" cy="8.2" r="4.5" fill={INK.fur} />
        <circle cx="6.2" cy="8.6" r="2.9" fill={INK.gold} />
      </Pair32>
      <path d="M16 4C24.5 4 31 10 31 17C31 24 23.5 28.5 16 28.5C8.5 28.5 1 24 1 17C1 10 7.5 4 16 4Z" fill={INK.navy} />
      <path d="M16 5C24 5 30 10.5 30 17C30 23 23 27.5 16 27.5C9 27.5 2 23 2 17C2 10.5 8 5 16 5Z" fill={INK.fur} />
      <path
        d="M16 10.5C14 10.5 12.8 8.6 10 8.6C6 8.6 3 13 3 17.2C3 22.5 11 26.5 16 26.5C21 26.5 29 22.5 29 17.2C29 13 26 8.6 22 8.6C19.2 8.6 18 10.5 16 10.5Z"
        fill={INK.cream}
      />
      <path
        d="M16 13.3C14 13.3 13 11.4 10.2 11.4C7.5 11.4 4.8 14.6 4.8 17.2C4.8 19.6 7 20.6 9.2 20.6C11.5 20.6 12.5 17.8 16 17.8C19.5 17.8 20.5 20.6 22.8 20.6C25 20.6 27.2 19.6 27.2 17.2C27.2 14.6 24.5 11.4 21.8 11.4C19 11.4 18 13.3 16 13.3Z"
        fill={INK.mask}
      />
      <Pair32>
        <ellipse cx="9.8" cy="16" rx="2.4" ry="2.7" fill="#f2ab3c" />
        <ellipse cx="10.2" cy="15.8" rx="1.5" ry="1.9" fill={INK.ink} />
        <circle cx="10.6" cy="14.9" r=".9" fill="#fff" />
      </Pair32>
      <path d="M13 20.4C13 19.2 19 19.2 19 20.4C19 21.8 17 23 16 23C15 23 13 21.8 13 20.4Z" fill={INK.ink} />
    </>
  );
}

/** The 16 px head, on whole pixels: ears, brow, mask band, two lit eyes, nose. */
function Head16() {
  return (
    <>
      <Pair16>
        <circle cx="3" cy="4" r="3" fill={INK.navy} />
        <circle cx="3" cy="4" r="1.7" fill={INK.gold} />
      </Pair16>
      <path
        d="M8 1.5C12.5 1.5 16 4.8 16 8.5C16 12 12 14.8 8 14.8C4 14.8 0 12 0 8.5C0 4.8 3.5 1.5 8 1.5Z"
        fill="#555c94"
      />
      <path
        d="M8 5C7 5 6.5 4 5 4C2.8 4 1 6.5 1 8.7C1 11.5 5 13.8 8 13.8C11 13.8 15 11.5 15 8.7C15 6.5 13.2 4 11 4C9.5 4 9 5 8 5Z"
        fill={INK.cream}
      />
      <path
        d="M2 7.5C2 6.3 3.3 5.5 5 5.5C6.5 5.5 7 6.5 8 6.5C9 6.5 9.5 5.5 11 5.5C12.7 5.5 14 6.3 14 7.5V8.5C14 9.5 13 10 12 10C10.5 10 10 9 8 9C6 9 5.5 10 4 10C3 10 2 9.5 2 8.5Z"
        fill="#38334c"
      />
      <rect x="4" y="7" width="2" height="2" rx=".6" fill="#ffc04d" />
      <rect x="10" y="7" width="2" height="2" rx=".6" fill="#ffc04d" />
      <path d="M6.5 10.5H9.5L8.5 12H7.5Z" fill={INK.ink} />
    </>
  );
}

/** The 64 px head, placed on its own 64 grid. */
function Head64() {
  return <Head64Art x={-29.4} y={-5.4} scale={0.12} />;
}

/** The head drawing a `size` box gets, with the viewBox it is drawn on. */
export function HeadMark({ size }: { readonly size: MarkSize }) {
  return size === 16 ? <Head16 /> : size === 32 ? <Head32 /> : <Head64 />;
}

/** One colour: the silhouette with the face cut out (even-odd), painted with `currentColor`. */
export function MonoMark() {
  return (
    <g transform="translate(-29.4 -5.4) scale(.12)" fill="currentColor">
      <path
        fillRule="evenodd"
        d="M322 102C352 102 378 118 392 131C430 114 470 106 511.5 106C553 106 593 114 631 131C645 118 671 102 701 102C738 102 771 138 771 190C771 232 756 262 742 285C751 303 755 322 754 342C752 382 735 410 707 434C660 474 575 533 511.5 533C448 533 363 474 316 434C288 410 271 382 269 342C268 322 272 303 281 285C267 262 252 232 252 190C252 138 285 102 322 102ZM511.5 213.5C470 213.5 452 181 408 181C372 181 345 211 325 241C305 271 289.5 312 289.5 345C289.5 385 335 430 385 453C420 469 440 473 465 485C482 493 497 496.5 511.5 496.5C526 496.5 541 493 558 485C583 473 603 469 638 453C688 430 733.5 385 733.5 345C733.5 312 718 271 698 241C678 211 651 181 615 181C571 181 553 213.5 511.5 213.5Z"
      />
      <path
        fillRule="evenodd"
        d={`${H.MASK_BAND}M409 268C388 268 377 284 377 304C377 326 391 342 409 342C427 342 441 326 441 304C441 284 430 268 409 268ZM614 268C593 268 582 284 582 304C582 326 596 342 614 342C632 342 646 326 646 304C646 284 635 268 614 268Z`}
      />
      <circle cx="414" cy="308" r="16" />
      <circle cx="609" cy="308" r="16" />
      <path d={NOSE_FLAT} />
    </g>
  );
}
