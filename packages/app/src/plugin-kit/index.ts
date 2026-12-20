/** The app/frame seam a client half is built over; runtime authority stays with the parent. */
export { createPortClient, type ClientMessage } from './port-client.ts';
export { buildClientHalf, type BuiltHalf, type HalfHooks, type View } from './half.ts';
export { FrameViewSchema, frameViewElement, type FrameView } from './frame-view.ts';
