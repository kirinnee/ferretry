import { endpoint, endpoints } from '@ferretry/kernel/contract';
import type { z } from 'zod';
import {
  CurrentLayoutSchema,
  LayoutAppliedSchema,
  LayoutListSchema,
  LayoutRemovedSchema,
  LayoutSaveRequestSchema,
  LayoutSchema,
  LayoutSetRequestSchema,
  LayoutSummarySchema,
  LayoutUseRequestSchema,
  ThemeAppliedSchema,
  ThemeListSchema,
  ThemeUseRequestSchema,
} from './wire.ts';

/** Every request here is a few names or a short list of keys, so the bound stays at what the routes read before. */
const body = <Request extends z.ZodType>(request: Request) => ({ request, maxBytes: 16 * 1024 });
const names = { layoutId: 'layout id' };

/** Every Layouts route, once: the daemon half serves these rows, and the app and `fy` call them. */
export const LayoutsEndpoints = endpoints({
  list: endpoint('GET /v1/layouts', { response: LayoutListSchema }),
  /** The layout with the owner's changes applied, and the theme, ready to draw. */
  current: endpoint('GET /v1/layouts/current', { response: CurrentLayoutSchema }),
  themes: endpoint('GET /v1/layouts/themes', { response: ThemeListSchema }),
  layout: endpoint('GET /v1/layouts/:layoutId', { response: LayoutSchema, names }),
  /** `fy layout set nav.side right`: one or several keys, saved whole or not at all. */
  set: endpoint('PATCH /v1/layouts/current', { ...body(LayoutSetRequestSchema), response: LayoutAppliedSchema }),
  choose: endpoint('PUT /v1/layouts/current', { ...body(LayoutUseRequestSchema), response: LayoutAppliedSchema }),
  chooseTheme: endpoint('PUT /v1/layouts/theme', { ...body(ThemeUseRequestSchema), response: ThemeAppliedSchema }),
  /** Drops the owner's changes and uses the built-in default. */
  reset: endpoint('POST /v1/layouts/reset', { response: LayoutAppliedSchema }),
  /** Keeps the layout in use under a new name. */
  save: endpoint('POST /v1/layouts', {
    ...body(LayoutSaveRequestSchema),
    response: LayoutSummarySchema,
    status: 201,
  }),
  remove: endpoint('DELETE /v1/layouts/:layoutId', { response: LayoutRemovedSchema, names }),
});
