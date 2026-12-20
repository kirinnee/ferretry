import { createElement, type ReactElement } from 'react';
import { z } from 'zod';
import type { BuiltHalf } from './half.ts';

const IdSchema = z.string().min(1).max(128);
const PanelPropsSchema = z.strictObject({
  subject: z.string().max(512).optional(),
  intent: z
    .strictObject({
      id: z.number().int().nonnegative(),
      action: z.string().min(1).max(128),
      target: z.string().max(512).optional(),
    })
    .optional(),
});

/**
 * The serializable part of each SDK view's props. A fetched view receives data, never another view's callbacks.
 * Onboarding's StepHost callbacks are not transferable: those hosts stay in the signed app.
 */
export const FrameViewSchema = z
  .discriminatedUnion('section', [
    z.strictObject({
      section: z.literal('screens'),
      id: IdSchema,
      props: z.strictObject({ params: z.record(z.string().max(128), z.string().max(2048).optional()) }),
    }),
    z.strictObject({ section: z.literal('panels'), id: IdSchema, props: PanelPropsSchema }),
    z.strictObject({ section: z.literal('settings'), id: IdSchema, props: z.strictObject({}) }),
    z.strictObject({ section: z.literal('renderers'), id: IdSchema, props: z.strictObject({ value: z.unknown() }) }),
    // An overlay a plugin draws in a corner box the app places (P3). It has no props: it is told nothing.
    z.strictObject({ section: z.literal('overlays'), id: IdSchema, props: z.strictObject({}) }),
  ])
  .refine(view => {
    try {
      JSON.stringify(view);
      structuredClone(view);
      return true;
    } catch {
      return false;
    }
  }, 'A frame view needs serializable data props.');
export type FrameView = z.infer<typeof FrameViewSchema>;

/** The same four view sections the app mounts, narrowed before React sees their props. */
export function frameViewElement(
  half: Extract<BuiltHalf, { kind: 'built' }>,
  view: FrameView,
): ReactElement | undefined {
  switch (view.section) {
    case 'screens': {
      const View = half.screens[view.id];
      return View === undefined ? undefined : createElement(View, view.props);
    }
    case 'panels': {
      const View = half.panels[view.id];
      return View === undefined ? undefined : createElement(View, view.props);
    }
    case 'settings': {
      const View = half.settings[view.id];
      return View === undefined ? undefined : createElement(View, view.props);
    }
    case 'renderers': {
      const View = half.renderers[view.id];
      return View === undefined ? undefined : createElement(View, view.props);
    }
    case 'overlays': {
      const View = half.hooks?.overlays?.[view.id];
      return View === undefined ? undefined : createElement(View, view.props);
    }
  }
}
