/**
 * THE ONE PLACE THE APP TAKES THE FRAME FROM (piece 7, 1b, item 2). The frame is anahy's `FaceFrame` (`face/frame/face-frame.tsx`,
 * port: `p7-port.md`); until it is merged this is a STAND-IN with the same props that draws nothing and says one hole. When the
 * real one is in, `FaceFrame` below renders it and `face-frame-stand-in.tsx` is deleted: no other file of the app changes.
 *
 * `setFaceFrame` is the test seam: a suite puts a frame double with the same props in its place and `resetFaceFrame` puts the real
 * one back, so a layer test never needs a Worker.
 */
import type { ComponentType } from 'react';
import { FaceFrameStandIn, type FaceFrameProps, facePaintStandIn } from './face-frame-stand-in.tsx';

export type { FaceFrameProps, FacePaint, FaceProblem } from './face-frame-stand-in.tsx';

export const facePaint = facePaintStandIn;

let frame: ComponentType<FaceFrameProps> = FaceFrameStandIn;

export function setFaceFrame(next: ComponentType<FaceFrameProps>): void {
  frame = next;
}

export function resetFaceFrame(): void {
  frame = FaceFrameStandIn;
}

export function FaceFrame(props: FaceFrameProps) {
  const Frame = frame;
  return <Frame {...props} />;
}
