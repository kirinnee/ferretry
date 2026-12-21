import { randomUUID } from 'node:crypto';
import { FerretSettingsController, type FerretSettingsOptions } from '../lib/ferret-settings/controller.ts';
import { ClientFerretSettingsGateway } from '../lib/ferret-settings/gateway.ts';
import { text } from '../lib/verb-io.ts';
import { defineVerbs } from './context.ts';

// `fy ferret model|effort|fast`: a ferret changes its own settings (or a helper's, with --ferret); mid-turn it is queued.
export default defineVerbs(({ client, env, verb, json, first }) => {
  const controller = (io: { success(message: string): void }) =>
    new FerretSettingsController(new ClientFerretSettingsGateway(client, () => randomUUID()), io, env?.FY_SESSION_ID);
  const options = (invocation: Parameters<typeof json>[0]): FerretSettingsOptions => {
    const ferret = text(invocation, 'ferret');
    return { ...(ferret === undefined ? {} : { ferret }), ...json(invocation) };
  };
  return {
    'ferret model <model>': verb(async (invocation, _presenter, io) => {
      await controller(io).model(first(invocation, 'model'), text(invocation, 'effort'), options(invocation));
    }),
    'ferret effort <level>': verb(async (invocation, _presenter, io) => {
      await controller(io).effort(first(invocation, 'level'), options(invocation));
    }),
    'ferret fast <state>': verb(async (invocation, _presenter, io) => {
      await controller(io).fast(first(invocation, 'state'), options(invocation));
    }),
  };
});
