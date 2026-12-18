import { EventsController } from '../lib/events/controller.ts';
import { count } from '../lib/verb-io.ts';
import { defineVerbs } from './context.ts';

export default defineVerbs(({ api, verb, json, first }) => ({
  // `fy events <id>` (V-0258): one ferret's journal after a cursor, paged through the daemon's events read.
  'events <id>': verb(async (invocation, _presenter, io) => {
    const after = count(invocation, 'after');
    const limit = count(invocation, 'limit');
    const options = {
      ...(after === undefined ? {} : { after }),
      ...(limit === undefined ? {} : { limit }),
      ...json(invocation),
    };
    // The read resolves a callsign itself, as every other ferret verb's does.
    await new EventsController(api, io).read(first(invocation, 'ferret id'), options);
  }),
}));
