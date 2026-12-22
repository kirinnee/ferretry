/**
 * THE FERRET: Ferretry's mascot, one component. A painted blue-violet ferret built from named parts, each with its
 * own pivot, so every pose and move is a transform on a part and never a second drawing.
 *
 *   <Ferret pose="cheer" />
 *
 * POSES: sit, wave, cheer, think, worried, sleep, peek. The pose is the only prop that changes the picture.
 *
 * SIZE: `size` is the height in px. With none, css sizes the drawing (a box that is wider than it is tall keeps
 * the ferret in proportion). From 200 px up the paper grain is drawn; under 200 px it is not, because a speck of
 * fibre at that size is noise and the pattern is not free. At 72 px and under the ferret is replaced by its HEAD
 * (`marks.tsx`: the 64, 32 or 16 px drawing, by size), because a whole ferret in a 40 px box is a smudge.
 *
 * MOTION (`ferret.css`): blink, breathe and an ear twitch by default, and each pose has its own move. The eyes follow
 * the pointer (two css variables on the drawing, so a move costs no render) and a tap makes the ferret hop. All of it
 * is transform and opacity only, and none of it runs under reduced motion (the OS setting OR the app's own Motion =
 * Reduced: `useMotionAllowed`) or in a hidden tab (`useDocumentVisible`): you then see the still pose.
 *
 * DECORATIVE: `aria-hidden`, never focusable. The words beside it carry the meaning.
 *
 * NO MARKUP STRINGS: the drawing is typed React elements, so there is no `innerHTML` and nothing for the Trusted Types
 * policy to refuse.
 */
import { type CSSProperties, type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useDocumentVisible } from '../hooks/use-document-visible.ts';
import { cn } from '../lib/class-names.ts';
import { useMotionAllowed } from '../use-motion-allowed.ts';
import './ferret.css';
import { HeadMark, markSizeFor } from './marks.tsx';
import { Arm, Defs, Head, Joint, ledgeClip, Mirror, type Paint, Paw, ThinkArm, Tail, Torso } from './parts.tsx';
import { type PoseName, POSES } from './poses.ts';

export interface FerretProps {
  readonly pose: PoseName;
  /** The height in px. See the header: the paper, and the head-only drawing at 72 and under, depend on it. */
  readonly size?: number;
  readonly className?: string;
  /** Eyes follow the pointer, and a tap makes the ferret hop. On by default. */
  readonly follow?: boolean;
}

/** The picture's own box: the viewBox the whole ferret is drawn in. */
const BOX = { x: 212, y: 72, width: 600, height: 880 } as const;
/** At this height and over, the paper grain is drawn. */
const PAPER_FROM = 200;
/** At this height and under, the head drawing replaces the whole ferret. */
const HEAD_ONLY_UP_TO = 72;

/** How far the pupils may travel, in picture units, and where the face sits in the box (a fraction of it). */
const LOOK = { x: 11, y: 8 } as const;
const FACE_AT = { x: 0.5, y: 0.26 } as const;
const POKE_MS = 900;

const clamp = (value: number): number => Math.max(-1, Math.min(1, value));

/** Points the eyes at a place on the page (or back to the middle with none). Two css variables: no render. */
function lookAt(node: SVGSVGElement, x: number | undefined, y: number | undefined): void {
  let dx = 0;
  let dy = 0;
  if (x !== undefined && y !== undefined) {
    const box = node.getBoundingClientRect();
    const reach = Math.max(box.width, 320);
    dx = clamp((x - (box.left + box.width * FACE_AT.x)) / reach);
    dy = clamp((y - (box.top + box.height * FACE_AT.y)) / reach);
  }
  node.style.setProperty('--fy-look-x', String(dx * LOOK.x));
  node.style.setProperty('--fy-look-y', String(dy * LOOK.y));
}

/** While `on`, the eyes follow the mouse anywhere on the page. A finger is a tap, not a look: the tap handler owns it. */
function useFollowPointer(node: RefObject<SVGSVGElement | null>, on: boolean): void {
  useEffect(() => {
    const target = node.current;
    if (!on || target === null) return;
    let frame = 0;
    const move = (event: PointerEvent): void => {
      if (event.pointerType === 'touch') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => lookAt(target, event.clientX, event.clientY));
    };
    window.addEventListener('pointermove', move, { passive: true });
    return () => {
      window.removeEventListener('pointermove', move);
      cancelAnimationFrame(frame);
      lookAt(target, undefined, undefined);
    };
  }, [node, on]);
}

/** A small box gets the head alone, never a whole ferret squeezed into it. */
function HeadFerret({
  pose,
  size,
  className,
}: {
  readonly pose: PoseName;
  readonly size: number;
  readonly className?: string;
}) {
  const mark = markSizeFor(size);
  return (
    <svg
      aria-hidden="true"
      className={cn('fy-mascot', className)}
      data-mascot-head={mark}
      data-pose={pose}
      focusable="false"
      height={size}
      viewBox={`0 0 ${mark} ${mark}`}
      width={size}
    >
      <HeadMark size={mark} />
    </svg>
  );
}

function PaintedFerret({
  pose: poseName,
  size,
  className,
  follow,
}: Required<Pick<FerretProps, 'follow'>> & Omit<FerretProps, 'follow'>) {
  const pose = POSES[poseName];
  // Unique per instance: two ferrets on one page must not share a gradient, a pattern or a clip.
  const id = `fy-mascot-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const paint: Paint = { id, grain: size === undefined || size >= PAPER_FROM };
  const moving = useMotionAllowed();
  const visible = useDocumentVisible();
  const node = useRef<SVGSVGElement>(null);
  const [poked, setPoked] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const alive = moving && visible;
  useFollowPointer(node, follow && alive);
  const poke = (event: { readonly clientX: number; readonly clientY: number }): void => {
    if (!follow || !alive || node.current === null) return;
    lookAt(node.current, event.clientX, event.clientY);
    setPoked(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setPoked(false);
      if (node.current !== null) lookAt(node.current, undefined, undefined);
    }, POKE_MS);
  };
  const style: CSSProperties | undefined =
    size === undefined ? undefined : { height: size, width: (size * BOX.width) / BOX.height };
  const raisedLeft = pose.raised === 'both';
  const raisedRight = pose.raised !== 'none';
  const paws = (
    <>
      {raisedLeft ? null : (
        <Joint name="pawL" pose={pose}>
          <Paw paint={paint} />
        </Joint>
      )}
      {raisedRight || pose.chin ? null : (
        <Joint name="pawR" pose={pose}>
          <Mirror>
            <Paw paint={paint} />
          </Mirror>
        </Joint>
      )}
    </>
  );
  return (
    <svg
      aria-hidden="true"
      className={cn('fy-mascot', className)}
      data-live={moving ? '' : undefined}
      data-paused={visible ? undefined : ''}
      data-pose={poseName}
      data-poke={poked ? '' : undefined}
      focusable="false"
      onClick={poke}
      ref={node}
      style={style}
      viewBox={`${BOX.x} ${BOX.y} ${BOX.width} ${BOX.height}`}
    >
      <Defs paint={paint} />
      {pose.pawsBehind ? paws : null}
      <g clipPath={ledgeClip(paint)}>
        <g data-hop="">
          <Joint name="all" pose={pose}>
            {pose.tail ? (
              <Joint name="tail" pose={pose}>
                <Tail />
              </Joint>
            ) : null}
            {raisedLeft ? (
              <Joint name="armL" pose={pose}>
                <Mirror>
                  <Arm />
                </Mirror>
              </Joint>
            ) : null}
            {raisedRight ? (
              <Joint name="armR" pose={pose}>
                <Arm />
              </Joint>
            ) : null}
            <Joint name="body" pose={pose}>
              <Torso paint={paint} />
            </Joint>
            <Joint name="head" pose={pose}>
              <Head paint={paint} pose={pose} />
            </Joint>
            {pose.chin ? <ThinkArm paint={paint} /> : null}
          </Joint>
        </g>
      </g>
      {pose.pawsBehind ? null : paws}
    </svg>
  );
}

export function Ferret({ pose, size, className, follow = true }: FerretProps) {
  return size !== undefined && size <= HEAD_ONLY_UP_TO ? (
    <HeadFerret className={className} pose={pose} size={size} />
  ) : (
    <PaintedFerret className={className} follow={follow} pose={pose} size={size} />
  );
}
