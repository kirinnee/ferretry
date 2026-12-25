/**
 * THE ONE PLACE THE APP TAKES THE FRAME FROM (piece 7, 1b): anahy's `FaceFrame` (`face/frame/face-frame.tsx`, port in
 * `p7-port.md`). The app mounts that one React part and never sees the port.
 *
 * `setFaceFrame` is the test seam: a suite puts a frame double with the same props in its place and `resetFaceFrame` puts the real
 * one back, so a layer test never needs a Worker or a real browser.
 */
import type { ComponentType } from 'react';
import { FaceFrame as RealFaceFrame, type FaceFrameProps } from '../frame/face-frame.tsx';

export { type FaceFrameProps, facePaint } from '../frame/face-frame.tsx';
export type { FacePaint } from '../frame/port.ts';

let frame: ComponentType<FaceFrameProps> = RealFaceFrame;

export function setFaceFrame(next: ComponentType<FaceFrameProps>): void {
  frame = next;
}

export function resetFaceFrame(): void {
  frame = RealFaceFrame;
}

export function FaceFrame(props: FaceFrameProps) {
  const Frame = frame;
  return <Frame {...props} />;
}
