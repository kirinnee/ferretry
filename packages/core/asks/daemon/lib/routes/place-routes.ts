import { type CallContext, NoEffectError, decodeParameter, jsonResponse, queryValues } from '@ferretry/kernel/contract';
import { PLACE_LIMITS, type PlaceThing, PlaceThingSchema, type PlacesApi, placeKey } from '../../../contract/places.ts';

const thingOf = (kind: string | undefined, id: string | undefined): PlaceThing => {
  const parsed = PlaceThingSchema.safeParse({ kind, id });
  if (!parsed.success)
    throw new NoEffectError(400, 'a thing is task, topic or item with its id, like task:F12', 'invalid');
  return parsed.data;
};

/** The tags of a page of rows, and one thing's tags and segments: what the plugins add, read afresh, never stored. */
export const placeRoutes = (places: Pick<PlacesApi, 'tags' | 'segments'>) =>
  ({
    'GET /v1/places/tags': async (call: CallContext) => {
      const asked = queryValues(call.request, 'on');
      if (asked.length > PLACE_LIMITS.things)
        throw new NoEffectError(400, `at most ${String(PLACE_LIMITS.things)} things at a time`, 'invalid');
      const things = asked.map(each => thingOf(...(each.split(/:(.*)/su, 2) as [string, string])));
      return jsonResponse({ tags: Object.fromEntries(await places.tags(things)) });
    },
    'GET /v1/places/:kind/:id': async (call: CallContext) => {
      const thing = thingOf(
        decodeParameter(call.params.get('kind') ?? ''),
        decodeParameter(call.params.get('id') ?? ''),
      );
      const [tags, segments] = await Promise.all([places.tags([thing]), places.segments(thing)]);
      return jsonResponse({ tags: tags.get(placeKey(thing)) ?? [], segments });
    },
  }) as const;
