import { type AuditActor, ferretOf } from '@ferretry/core-gate/contract';
import { ApiError, type CallContext, type FerretId, queryValue } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { PairedDeviceIdSchema } from '@ferretry/plugin-access/contract';
import { FerretEndpoints, OnceSchema, PersonEndpoints, READ_WAIT_MAX_MS } from '../contract/index.ts';
import type { WorkerAccess } from './lib/service.ts';
import type { WorkerPages } from './lib/pages.ts';
import type { WorkerTerminals } from './lib/terminals.ts';

const ferretOnly = (call: CallContext): FerretId => {
  const ferret = ferretOf(call);
  if (ferret === undefined)
    throw new ApiError(403, 'only a ferret runs commands on a worker computer; log in there yourself', 'ferret_only');
  return ferret;
};

const actorOf = (call: CallContext): AuditActor => {
  const { credential } = call;
  return credential?.tokenClass === 'device'
    ? { kind: 'device', deviceId: credential.principal.holder }
    : { kind: 'host' };
};

const device = (id: string): string => {
  const parsed = PairedDeviceIdSchema.safeParse(id);
  if (!parsed.success) throw new ApiError(400, 'that is no id of a worker computer', 'invalid');
  return parsed.data;
};

const count = (call: CallContext, name: string, most = Number.MAX_SAFE_INTEGER): number => {
  const text = queryValue(call.request, name);
  if (text === undefined) return 0;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0) throw new ApiError(400, `${name} is a whole number`, 'invalid');
  return Math.min(value, most);
};

export function workerAccessRoutes(
  access: WorkerAccess,
  terminals: Pick<WorkerTerminals, 'open'>,
  pages: Pick<WorkerPages, 'open'>,
) {
  const runOf = (call: CallContext, id: string) => {
    const run = access.runOf(ferretOnly(call), id);
    if (run === undefined)
      throw new ApiError(404, 'there is no such run of yours (what one printed is kept for ten minutes)', 'not_found');
    return run;
  };
  return {
    ...serveEndpoints(FerretEndpoints, {
      mine: async ({ call }) => access.mine(ferretOnly(call)),
      ask: async ({ call, body }) => await access.ask(ferretOnly(call), body),
      runs: async ({ call }) => access.runsOf(ferretOnly(call)),
      run: async ({ call, body }) => await access.run(ferretOnly(call), body),
      read: async ({ call, params }) =>
        await runOf(call, params.run).read(
          count(call, 'out'),
          count(call, 'err'),
          count(call, 'wait', READ_WAIT_MAX_MS),
        ),
      terminal: async ({ call, body }) => await terminals.open(ferretOnly(call), body),
      page: async ({ call, body }) => await pages.open(ferretOnly(call), body),
      stop: async ({ call, params }) => {
        const run = runOf(call, params.run);
        const done = run.end === undefined;
        run.stop('The ferret stopped it.');
        return { done };
      },
    }),
    ...serveEndpoints(PersonEndpoints, {
      view: async () => await access.view(),
      commands: async ({ call, params }) => {
        const before = OnceSchema.safeParse(queryValue(call.request, 'before'));
        return await access.commandsOn(device(params.worker), before.success ? before.data : undefined);
      },
      askPress: async ({ params, body }) => await access.askPress(params.ask, body.press),
      answer: async ({ call, params, body }) => await access.answer(params.ask, body, actorOf(call)),
      workerPress: async ({ params, body }) => await access.workerPress(device(params.worker), body.press),
      reaches: async ({ params, body }) => await access.reaches(device(params.worker), body),
      end: async ({ call, params }) => ({
        done: await access.endFor(device(params.worker), params.ferret, actorOf(call)),
      }),
    }),
  };
}
