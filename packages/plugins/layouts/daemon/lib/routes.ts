/** Layouts' route handlers: ask the service, answer. Refusals are final sentences with a code. */
import { type ApiResponse, errorResponse } from '@ferretry/kernel/contract';
import { type RawAnswer, rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import { LAYOUT_CODES, LayoutIdSchema, LayoutsEndpoints } from '../../contract/index.ts';
import type { LayoutsService, Outcome, Refusal } from './service.ts';

function refusalResponse(refusal: Refusal): ApiResponse {
  switch (refusal.kind) {
    case 'invalid':
      return errorResponse(422, 'that layout cannot be used', refusal.code, { issues: refusal.issues });
    case 'unknown':
      return errorResponse(404, refusal.sentence, refusal.code);
    case 'conflict':
      return errorResponse(409, refusal.sentence, refusal.code);
  }
}

/** What the row answers, or the refusal the service gave. */
const answer = <T, A>(outcome: Outcome<T>, ok: (value: T) => A): A | RawAnswer =>
  outcome.ok ? ok(outcome.value) : rawAnswer(refusalResponse(outcome.refusal));

const noSuchLayout = () => rawAnswer(errorResponse(404, 'there is no such layout', LAYOUT_CODES.unknown));

export function layoutsRoutes(service: LayoutsService) {
  return serveEndpoints(LayoutsEndpoints, {
    list: async () => service.list(),
    current: async () => service.current(),
    themes: async () => service.themes(),
    layout: async ({ params }) => {
      const id = LayoutIdSchema.safeParse(params.layoutId);
      const layout = id.success ? service.layout(id.data) : undefined;
      return layout ?? noSuchLayout();
    },
    set: async ({ body }) => answer(await service.set(body.changes), current => ({ current })),
    choose: async ({ body }) => answer(await service.use(body.layout), current => ({ current })),
    chooseTheme: async ({ body }) => answer(await service.useTheme(body.theme), current => ({ current })),
    reset: async () => answer(await service.reset(), current => ({ current })),
    save: async ({ body }) => answer(await service.save(body.id), saved => saved),
    remove: async ({ params }) => {
      const id = LayoutIdSchema.safeParse(params.layoutId);
      if (!id.success) return noSuchLayout();
      return answer(await service.remove(id.data), removed => ({ id: removed, removed: true as const }));
    },
  });
}
