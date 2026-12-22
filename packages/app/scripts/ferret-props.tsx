/**
 * Things a landing-page ferret holds or wears. A prop is drawn in the ferret's own picture units (1024 by 1024): a
 * `front` prop stands on the ledge before the chest (the paws step aside for it), a `head` prop is worn. Nothing here
 * ships in the app bundle: the pictures are written as svg files by `ferret-pictures.tsx`.
 */
import type { ReactNode } from 'react';
import { INK } from '../src/ui/ferret/palette.ts';

export type PropName = 'laptop' | 'terminal' | 'browser' | 'chart' | 'letter' | 'key' | 'plugin' | 'mug' | 'headset';

export interface Prop {
  readonly where: 'front' | 'head';
  readonly art: ReactNode;
}

const N = INK.navy;

/** A card standing on the ledge: a rounded sheet with a drawing on it. */
const Card = ({ fill = '#f8f4ea', top = 640, children }: { fill?: string; top?: number; children: ReactNode }) => (
  <g>
    <rect fill={fill} height={960 - top} rx="22" stroke={N} strokeWidth="7" width="320" x="352" y={top} />
    {children}
  </g>
);

const Line = ({ d, color, width = 12 }: { d: string; color: string; width?: number }) => (
  <path d={d} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" strokeWidth={width} />
);

export const PROPS: Readonly<Record<PropName, Prop>> = {
  laptop: {
    where: 'front',
    art: (
      <Card fill="#c9d3e6" top={650}>
        <path
          d="M512 720C492 720 478 736 478 754C478 778 500 794 512 802C524 794 546 778 546 754C546 736 532 720 512 720Z"
          fill={INK.gold}
        />
      </Card>
    ),
  },
  terminal: {
    where: 'front',
    art: (
      <Card fill="#2a2745">
        <Line color={INK.gold} d="M396 716L430 744L396 772M452 776H512" width={14} />
        <Line color="#8fb8cd" d="M396 816H560" width={10} />
      </Card>
    ),
  },
  browser: {
    where: 'front',
    art: (
      <Card>
        <path d="M352 690H672" stroke={N} strokeWidth="7" />
        <circle cx="384" cy="666" fill={INK.blush} r="8" />
        <circle cx="410" cy="666" fill={INK.gold} r="8" />
        <rect fill="#c5dae4" height="20" rx="10" width="200" x="438" y="656" />
        <circle cx="512" cy="768" fill={INK.chest} r="48" stroke={N} strokeWidth="7" />
        <path
          d="M464 768H560M512 720C484 750 484 786 512 816C540 786 540 750 512 720"
          fill="none"
          stroke={N}
          strokeWidth="6"
        />
      </Card>
    ),
  },
  chart: {
    where: 'front',
    art: (
      <Card>
        <rect fill={INK.chest} height="80" rx="6" width="38" x="392" y="764" />
        <rect fill={INK.gold} height="120" rx="6" width="38" x="446" y="724" />
        <rect fill={INK.blush} height="100" rx="6" width="38" x="500" y="744" />
        <rect fill={INK.fur} height="154" rx="6" width="38" x="554" y="690" />
      </Card>
    ),
  },
  letter: {
    where: 'front',
    art: (
      <g>
        <rect fill="#fbf6ea" height="230" rx="16" stroke={N} strokeWidth="7" width="280" x="372" y="690" />
        <path d="M376 700L512 804L648 700" fill="none" stroke={N} strokeLinejoin="round" strokeWidth="7" />
        <circle cx="512" cy="796" fill={INK.blush} r="24" stroke={N} strokeWidth="6" />
      </g>
    ),
  },
  key: {
    where: 'front',
    art: (
      <g>
        <circle cx="512" cy="690" fill={INK.gold} r="62" stroke={N} strokeWidth="8" />
        <circle cx="512" cy="690" fill={INK.chest} r="24" stroke={N} strokeWidth="7" />
        <path
          d="M494 750H530V850H566V880H530V930H494Z"
          fill={INK.gold}
          stroke={N}
          strokeLinejoin="round"
          strokeWidth="8"
        />
      </g>
    ),
  },
  plugin: {
    where: 'front',
    art: (
      <path
        d="M410 700H474C462 660 562 660 550 700H614V764C654 752 654 852 614 840V930H410V840C446 850 446 754 410 764Z"
        fill="#8fc3b4"
        stroke={N}
        strokeLinejoin="round"
        strokeWidth="8"
      />
    ),
  },
  mug: {
    where: 'front',
    art: (
      <g>
        <path d="M592 780C652 772 652 862 588 856" fill="none" stroke={N} strokeWidth="16" />
        <path
          d="M430 752H596V850C596 900 570 920 512 920C454 920 430 900 430 850Z"
          fill={INK.blush}
          stroke={N}
          strokeWidth="7"
        />
        <Line color="#c9d3e6" d="M480 726C466 706 494 694 480 672M536 726C522 706 550 694 536 672" width={9} />
      </g>
    ),
  },
  headset: {
    where: 'head',
    art: (
      <g>
        <path d="M286 330C236 40 786 40 738 330" fill="none" stroke={N} strokeWidth="34" />
        <path d="M286 330C236 44 786 44 738 330" fill="none" stroke={INK.gold} strokeWidth="20" />
        <rect fill={INK.gold} height="112" rx="28" stroke={N} strokeWidth="8" width="58" x="248" y="270" />
        <rect fill={INK.gold} height="112" rx="28" stroke={N} strokeWidth="8" width="58" x="718" y="270" />
        <path d="M276 380C290 450 350 478 412 470" fill="none" stroke={N} strokeLinecap="round" strokeWidth="11" />
        <rect fill={N} height="30" rx="15" width="50" x="404" y="452" />
      </g>
    ),
  },
};
