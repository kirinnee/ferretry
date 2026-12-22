/**
 * The parts of the painted ferret, each a small component that draws one named thing. They know nothing about poses
 * beyond which face to wear: the joints (`Joint`) carry the pivots, the poses live in `poses.ts` and the motion in
 * `ferret.css`. Every colour comes from `palette.ts` and every outline from `shapes.ts`.
 *
 * A part that has a twin (ear, eye, paw, arm) is drawn once, on the left, and the right one is the same element
 * inside `Mirror`.
 */
import type { ReactNode } from 'react';
import { INK } from './palette.ts';
import { PAPER_TILE, paperFibres } from './paper.ts';
import { type Joint as JointName, PIVOT, type PoseSpec } from './poses.ts';
import * as S from './shapes.ts';

/** What every part needs to paint: the instance's id prefix (so two ferrets never share a gradient) and the paper. */
export interface Paint {
  readonly id: string;
  readonly grain: boolean;
}

const url = (paint: Paint, name: string): string => `url(#${paint.id}-${name})`;

export function Mirror({ children }: { readonly children: ReactNode }) {
  return <g transform={S.MIRROR}>{children}</g>;
}

/** A pair: the left one as drawn, the right one mirrored. */
function Twin({ children }: { readonly children: ReactNode }) {
  return (
    <>
      {children}
      <Mirror>{children}</Mirror>
    </>
  );
}

/**
 * One movable part. The OUTER group holds the pose (a fixed transform), the INNER one (`data-m`) is the only thing
 * the css ever animates, so a move never fights the pose it starts from.
 */
export function Joint({
  name,
  pose,
  children,
}: {
  readonly name: JointName;
  readonly pose: PoseSpec;
  readonly children: ReactNode;
}) {
  const [x, y] = PIVOT[name];
  const transformOrigin = `${x}px ${y}px`;
  return (
    <g data-j={name} style={{ transformOrigin, transform: pose.at[name] }}>
      <g data-m={name} style={{ transformOrigin }}>
        {children}
      </g>
    </g>
  );
}

/** Gradients, paper and the clip that hides everything below the ledge. One set per ferret. */
export function Defs({ paint }: { readonly paint: Paint }) {
  const { id } = paint;
  const fibres = paperFibres();
  return (
    <defs>
      <linearGradient id={`${id}-furH`} gradientUnits="userSpaceOnUse" x1="0" y1="105" x2="0" y2="360">
        <stop stopColor="#757ba7" />
        <stop offset=".45" stopColor={INK.fur} />
        <stop offset="1" stopColor="#666c9c" />
      </linearGradient>
      <linearGradient id={`${id}-under`} gradientUnits="userSpaceOnUse" x1="0" y1="300" x2="0" y2="520">
        <stop stopColor="#4c5088" />
        <stop offset=".55" stopColor="#43487b" />
        <stop offset="1" stopColor="#393d6e" />
      </linearGradient>
      <linearGradient id={`${id}-furB`} gradientUnits="userSpaceOnUse" x1="0" y1="500" x2="0" y2="860">
        <stop stopColor="#6a719f" />
        <stop offset=".45" stopColor={INK.furLow} />
        <stop offset=".8" stopColor="#5f6698" />
        <stop offset="1" stopColor="#6870a0" />
      </linearGradient>
      <linearGradient id={`${id}-neck`} gradientUnits="userSpaceOnUse" x1="0" y1="460" x2="0" y2="560">
        <stop stopColor="#4d5287" />
        <stop offset="1" stopColor="#474b7e" />
      </linearGradient>
      <linearGradient id={`${id}-iris`} x1="0" y1="0" x2=".5" y2="1">
        <stop offset=".2" stopColor={INK.iris1} />
        <stop offset="1" stopColor={INK.iris2} />
      </linearGradient>
      <radialGradient
        id={`${id}-motR`}
        gradientUnits="userSpaceOnUse"
        cx="0"
        cy="0"
        r="1"
        gradientTransform="translate(700 760) scale(66 120)"
      >
        <stop stopColor="#7d84b0" stopOpacity=".55" />
        <stop offset="1" stopColor="#7d84b0" stopOpacity="0" />
      </radialGradient>
      <radialGradient
        id={`${id}-motL`}
        gradientUnits="userSpaceOnUse"
        cx="0"
        cy="0"
        r="1"
        gradientTransform="translate(330 790) scale(56 110)"
      >
        <stop stopColor="#7d84b0" stopOpacity=".55" />
        <stop offset="1" stopColor="#7d84b0" stopOpacity="0" />
      </radialGradient>
      {paint.grain ? (
        <pattern id={`${id}-paper`} width={PAPER_TILE} height={PAPER_TILE} patternUnits="userSpaceOnUse">
          <g fill="none" strokeWidth="1.3">
            <path d={fibres.light} stroke="#fff" strokeOpacity=".06" />
            <path d={fibres.dark} stroke="#14123a" strokeOpacity=".04" />
          </g>
        </pattern>
      ) : null}
      <clipPath id={`${id}-ledge`}>
        <rect x="-200" y="-400" width="1424" height={S.LEDGE_Y + 400} />
      </clipPath>
    </defs>
  );
}

/** The clip that hides the body below the ledge. */
export const ledgeClip = (paint: Paint): string => url(paint, 'ledge');

/** Paper laid over a shape (nothing when the ferret is small). */
function Paper({ paint, d }: { readonly paint: Paint; readonly d: string }) {
  return paint.grain ? <path d={d} fill={url(paint, 'paper')} /> : null;
}

function Ear({ paint, sheen }: { readonly paint: Paint; readonly sheen: string }) {
  return (
    <>
      <path d={S.EAR_FILL} fill={url(paint, 'furH')} />
      <path d={S.EAR_RIM} fill={INK.rim} />
      <path d={sheen} fill={INK.sheen} />
      <path d={S.EAR} fill="none" stroke={INK.navy} strokeWidth="6" />
      <path d={S.EAR_INNER} fill={INK.amber} />
      <path d={S.EAR_INNER_LIT} fill={INK.gold} />
      <path d={S.EAR_INNER_EDGE} fill={INK.navy} />
      <Paper paint={paint} d={S.EAR_FILL} />
    </>
  );
}

function Eye({ paint }: { readonly paint: Paint }) {
  return (
    <>
      <ellipse cx="410.5" cy="301.5" rx="28.5" ry="35.5" fill={INK.ink} />
      <ellipse cx="410.3" cy="305" rx="21.7" ry="26.2" fill={url(paint, 'iris')} />
      <ellipse cx="414.6" cy="298.5" rx="18.7" ry="24.3" fill={INK.ink} />
      <ellipse cx="418" cy="289" rx="8.5" ry="9.3" fill={INK.white} />
      <circle cx="398.5" cy="317.5" r="3.8" fill={INK.white} />
    </>
  );
}

/** The two open eyes. `data-look` is the wrapper the pointer moves (two css variables, no render). */
function Eyes({ paint }: { readonly paint: Paint }) {
  return (
    <g data-look="">
      <Twin>
        <Eye paint={paint} />
      </Twin>
    </g>
  );
}

/** The lid is a skin-coloured patch that blinks in; a shut eye (sleep, cheer) wears it all the time, with its line. */
function Lid({ spec, mirrored = false }: { readonly spec: PoseSpec; readonly mirrored?: boolean }) {
  const arc = spec.eyes === 'happy' ? S.LID_ARC_HAPPY : S.LID_ARC_CLOSED;
  const patch = (
    <>
      <ellipse cx="410.5" cy="301.5" rx="30" ry="37" fill={INK.mask} />
      <path d={arc} fill="none" stroke={INK.cream} strokeWidth={spec.eyes === 'happy' ? 9 : 8} strokeLinecap="round" />
    </>
  );
  return (
    <g data-lid="" opacity={spec.eyes === 'open' ? 0 : undefined}>
      {mirrored ? <Mirror>{patch}</Mirror> : patch}
    </g>
  );
}

function Brow() {
  return <path d={S.BROW} fill="none" stroke={INK.mask} strokeWidth="11" strokeLinecap="round" />;
}

const line = {
  fill: 'none',
  stroke: INK.ink,
  strokeWidth: 8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

function Mouth({ name }: { readonly name: PoseSpec['mouth'] }) {
  switch (name) {
    case 'none':
      return null;
    case 'smile':
      return <path d={S.MOUTH_SMILE} {...line} />;
    case 'small':
      return <path d={S.MOUTH_SMALL} {...line} />;
    case 'worried':
      return <path d={S.MOUTH_WORRIED} {...line} />;
    case 'open':
      return (
        <>
          <path d={S.MOUTH_OPEN} fill={INK.ink} />
          <path d={S.TONGUE} fill={INK.tongue} />
          <path d={S.MOUTH_OPEN_LINE} {...line} />
        </>
      );
  }
}

function Nose() {
  return (
    <>
      <path d={S.NOSE_OUTER} fill={INK.ink} />
      <path d={S.NOSE_INNER} fill={INK.nose} />
      <ellipse cx="500.5" cy="365.7" rx="15.6" ry="5.5" transform="rotate(-2 500 365)" fill={INK.noseShine} />
    </>
  );
}

export function Head({ paint, pose }: { readonly paint: Paint; readonly pose: PoseSpec }) {
  const open = pose.eyes === 'open';
  return (
    <>
      <Joint name="earL" pose={pose}>
        <Ear paint={paint} sheen={S.EAR_SHEEN_LEFT} />
      </Joint>
      <Joint name="earR" pose={pose}>
        <Mirror>
          <Ear paint={paint} sheen={S.EAR_SHEEN_RIGHT} />
        </Mirror>
      </Joint>
      <path d={S.HEAD} fill={url(paint, 'furH')} />
      <path d={S.HEAD_SHADE} fill={url(paint, 'under')} />
      <path d={S.HEAD_SHEEN_TOP} fill={INK.sheen} />
      <path d={S.HEAD_SHEEN_SIDE} fill={INK.sheen} />
      <path d={S.HEAD_SHEEN_SPOT} fill={INK.sheen} />
      <Paper paint={paint} d={S.HEAD} />
      <path d={S.HEAD_TOP_LINE} fill="none" stroke={INK.navy} strokeWidth="5.8" />
      <Twin>
        <path d={S.TORN} fill="none" stroke={INK.navy} strokeWidth="6" strokeLinejoin="round" strokeLinecap="round" />
      </Twin>
      <Twin>
        <path d={S.JAW_MARK} fill={INK.navy} />
      </Twin>
      <path d={S.FACE_SHADE} fill={INK.creamShade} />
      <path d={S.FACE_LIT} fill={INK.cream} />
      <path d={S.FACE_HIGHLIGHT} fill={INK.white} />
      <path d={S.MASK_BAND} fill={INK.mask} />
      <Paper paint={paint} d={S.FACE_SHADE} />
      {pose.brows ? (
        <>
          <Joint name="browL" pose={pose}>
            <Brow />
          </Joint>
          <Joint name="browR" pose={pose}>
            <Mirror>
              <Brow />
            </Mirror>
          </Joint>
        </>
      ) : null}
      <ellipse cx="360.5" cy="368" rx="35.3" ry="24" transform="rotate(8 360.5 368)" fill={INK.blush} />
      <ellipse cx="662.5" cy="368" rx="35.3" ry="24" transform="rotate(-8 662.5 368)" fill={INK.blush} />
      {open ? (
        <Joint name="look" pose={pose}>
          <Eyes paint={paint} />
        </Joint>
      ) : null}
      <Lid spec={pose} />
      <Lid mirrored spec={pose} />
      <Mouth name={pose.mouth} />
      <Nose />
    </>
  );
}

export function Torso({ paint }: { readonly paint: Paint }) {
  return (
    <>
      <path d={S.BODY} fill={INK.rim} />
      <path d={S.BODY_SHADE} fill={url(paint, 'furB')} />
      <path d={S.BODY_SHEEN} fill={INK.sheen} />
      <path d={S.NECK} fill={url(paint, 'neck')} />
      <path d={S.BODY} fill={url(paint, 'motR')} />
      <path d={S.BODY} fill={url(paint, 'motL')} />
      <path d={S.CHEST_DEEP} fill={INK.chestDeep} />
      <path d={S.CHEST} fill={INK.chest} />
      <linearGradient id={`${paint.id}-wa`} gradientUnits="userSpaceOnUse" x1="0" y1="590" x2="0" y2="800">
        <stop stopColor="#afcfdb" />
        <stop offset=".36" stopColor="#abccd9" />
        <stop offset=".48" stopColor="#a4c8d6" stopOpacity=".85" />
        <stop offset=".75" stopColor="#a0c6d5" stopOpacity=".45" />
        <stop offset="1" stopColor="#9cc3d3" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${paint.id}-wb`} gradientUnits="userSpaceOnUse" x1="0" y1="585" x2="0" y2="680">
        <stop stopColor="#86b0c9" stopOpacity="0" />
        <stop offset="1" stopColor="#83adc7" />
      </linearGradient>
      <path d={S.WASH_POOL} fill={url(paint, 'wb')} />
      <path d={S.WASH_EDGE} fill={url(paint, 'wa')} />
      <path d={S.WASH_BLOT} fill="#86b1c9" opacity=".5" />
      <Paper paint={paint} d={S.BODY} />
      <path d={S.BODY} fill="none" stroke={INK.navy} strokeWidth="6" />
    </>
  );
}

export function Paw({ paint }: { readonly paint: Paint }) {
  return (
    <>
      <path d={S.PAW_SHADE} fill={INK.pawShade} />
      <path d={S.PAW} fill={INK.paw} />
      <path d={S.PAW_SHEEN} fill={INK.pawSheen} />
      <Paper paint={paint} d={S.PAW_PAPER} />
      <path d={S.PAW_LINES} fill={INK.ink} />
    </>
  );
}

/** A raised arm (the right one), coming up from behind the shoulder. */
export function Arm() {
  return (
    <g transform="translate(-14 -96)">
      <path d={S.ARM} fill={INK.furLow} />
      <path d={S.ARM_SHADE} fill={INK.rim} />
      <path d={S.ARM_LINE} fill="none" stroke={INK.navy} strokeWidth="6" />
      <path d={S.ARM_HAND} fill={INK.paw} stroke={INK.ink} strokeWidth="8" strokeLinejoin="round" />
      <path d={S.ARM_FINGERS} fill="none" stroke={INK.ink} strokeWidth="7" strokeLinecap="round" />
      <path d={S.ARM_PALM} fill={INK.blush} />
      <ellipse cx="689" cy="573" rx="6.5" ry="8.5" fill={INK.blush} />
      <ellipse cx="722" cy="562" rx="7" ry="9" fill={INK.blush} />
      <ellipse cx="752" cy="572" rx="6.5" ry="8.5" fill={INK.blush} />
    </g>
  );
}

/** The arm that holds the chin; it is drawn over the head. */
export function ThinkArm({ paint }: { readonly paint: Paint }) {
  return (
    <>
      <path d={S.THINK_ARM} fill={url(paint, 'furB')} />
      <path d={S.THINK_ARM_SHADE} fill={INK.rim} />
      <path d={S.THINK_ARM_LINE} fill="none" stroke={INK.navy} strokeWidth="6" />
      <path d={S.THINK_HAND} fill={INK.paw} stroke={INK.ink} strokeWidth="8" strokeLinejoin="round" />
      <path d={S.THINK_HAND_SHEEN} fill={INK.pawSheen} opacity=".6" />
      <path d={S.THINK_FINGERS} fill="none" stroke={INK.ink} strokeWidth="7" strokeLinecap="round" />
    </>
  );
}

export function Tail() {
  return (
    <>
      <path d={S.TAIL} fill={INK.furLow} />
      <path d={S.TAIL_SHADE} fill={INK.rim} />
      <path d={S.TAIL_TIP} fill={INK.paw} />
      <path d={S.TAIL_LINE} fill="none" stroke={INK.navy} strokeWidth="6" strokeLinejoin="round" />
    </>
  );
}
