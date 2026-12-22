/**
 * The joints and the poses. Every movable part has a pivot (in picture units) and a pose is only a list of joint
 * transforms plus the face to wear, so adding a pose never touches a drawing.
 */
export type Joint =
  | 'all'
  | 'body'
  | 'head'
  | 'earL'
  | 'earR'
  | 'browL'
  | 'browR'
  | 'pawL'
  | 'pawR'
  | 'armL'
  | 'armR'
  | 'tail'
  | 'look';

export const PIVOT: Readonly<Record<Joint, readonly [number, number]>> = {
  all: [512, 887],
  body: [512, 887],
  head: [512, 505],
  earL: [391, 135.5],
  earR: [632, 135.5],
  browL: [405, 212],
  browR: [618, 212],
  pawL: [400, 860],
  pawR: [623, 860],
  armL: [350, 680],
  armR: [673, 680],
  tail: [690, 880],
  look: [512, 302],
};

export type PoseName = 'sit' | 'wave' | 'cheer' | 'think' | 'worried' | 'sleep' | 'peek';
export const POSE_NAMES: readonly PoseName[] = ['sit', 'wave', 'cheer', 'think', 'worried', 'sleep', 'peek'];

export interface PoseSpec {
  /** The resting transform of each joint, as CSS. */
  readonly at: Readonly<Partial<Record<Joint, string>>>;
  readonly eyes: 'open' | 'closed' | 'happy';
  readonly mouth: 'none' | 'smile' | 'open' | 'worried' | 'small';
  /** Which arms are raised: the right one waves, both cheer. */
  readonly raised: 'none' | 'right' | 'both';
  /** A paw under the chin. */
  readonly chin?: true;
  readonly brows?: true;
  readonly tail?: true;
  /** The paws are drawn behind the body (the ferret has put its head down on them). */
  readonly pawsBehind?: true;
}

export const POSES: Readonly<Record<PoseName, PoseSpec>> = {
  sit: { at: {}, eyes: 'open', mouth: 'smile', raised: 'none' },
  wave: {
    at: { head: 'rotate(4deg)', armR: 'rotate(18deg)', body: 'rotate(-1deg)' },
    eyes: 'open',
    mouth: 'open',
    raised: 'right',
  },
  cheer: {
    at: {
      all: 'translateY(-14px)',
      head: 'translateY(-8px)',
      armR: 'rotate(24deg)',
      armL: 'rotate(-24deg)',
      earL: 'rotate(-5deg)',
      earR: 'rotate(5deg)',
    },
    eyes: 'happy',
    mouth: 'open',
    raised: 'both',
    tail: true,
  },
  think: {
    at: {
      head: 'rotate(-6deg)',
      look: 'translate(9px,-10px)',
      earR: 'rotate(6deg)',
      browR: 'translateY(-7px) rotate(8deg)',
      browL: 'translateY(2px) rotate(8deg)',
    },
    eyes: 'open',
    mouth: 'small',
    raised: 'none',
    chin: true,
    brows: true,
  },
  worried: {
    at: {
      head: 'translateY(12px) rotate(2deg)',
      earL: 'rotate(-13deg)',
      earR: 'rotate(13deg)',
      look: 'translate(-6px,5px)',
      browL: 'rotate(-20deg)',
      browR: 'rotate(20deg)',
    },
    eyes: 'open',
    mouth: 'worried',
    raised: 'none',
    brows: true,
  },
  sleep: {
    at: {
      all: 'translateY(384px)',
      head: 'rotate(-5deg)',
      earL: 'rotate(-7deg)',
      earR: 'rotate(7deg)',
      pawL: 'translate(-78px,0)',
      pawR: 'translate(78px,0)',
      body: 'scale(.68,1)',
    },
    eyes: 'closed',
    mouth: 'small',
    raised: 'none',
    pawsBehind: true,
  },
  peek: {
    at: {
      all: 'translateY(478px)',
      look: 'translateY(-4px)',
      pawL: 'translate(-96px,-2px)',
      pawR: 'translate(96px,-2px)',
    },
    eyes: 'open',
    mouth: 'none',
    raised: 'none',
  },
};
