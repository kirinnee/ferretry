import type { z } from 'zod';
import { parseBody } from '../contract/body.ts';
import type { Endpoint, EndpointParameter, EndpointTable } from '../contract/endpoint.ts';
import { ApiError, type ApiResponse, decodeParameter, jsonResponse } from '../contract/http.ts';
import type { CallContext, RouteHandler } from '../contract/route.ts';
import type { PluginClient } from './implement.ts';

// biome-ignore lint/suspicious/noExplicitAny: reads the type parameters of a row, whatever they are
type KeyOf<Row> = Row extends Endpoint<infer Key, any, any> ? Key : never;
// biome-ignore lint/suspicious/noExplicitAny: as above
type RequestOf<Row> = Row extends Endpoint<any, infer Request, any> ? Request : never;
// biome-ignore lint/suspicious/noExplicitAny: as above
type ResponseOf<Row> = Row extends Endpoint<any, any, infer Response> ? Response : never;

// ─── the daemon half ──────────────────────────────────────────────────────────────────────────────────────────────

const RAW: unique symbol = Symbol('fy.raw-answer');

/** An answer the handler built itself. See {@link rawAnswer}. */
export interface RawAnswer {
  readonly [RAW]: ApiResponse;
}

/** For the one answer that is not the row's own: a refusal with a body of its own, a `202`, a redaction in progress. */
export const rawAnswer = (response: ApiResponse): RawAnswer => Object.freeze({ [RAW]: response });

/** What a handler is given: the call as the kernel admitted it, its body parsed and its path parameters decoded. */
export type EndpointCall<Row> = {
  readonly call: CallContext;
  readonly params: { readonly [Name in EndpointParameter<KeyOf<Row>>]: string };
  readonly body: RequestOf<Row> extends z.ZodType ? z.output<RequestOf<Row>> : undefined;
};

/** Answers the row's own response value, or a {@link rawAnswer}. */
export type EndpointHandler<Row> = (given: EndpointCall<Row>) => Promise<z.input<ResponseOf<Row>> | RawAnswer>;

export type EndpointHandlers<Table extends EndpointTable> = {
  readonly [Name in keyof Table]: EndpointHandler<Table[Name]>;
};

/** The half's `routes`, keyed by the manifest's route keys: a row the manifest does not declare does not compile. */
export type ServedEndpoints<Table extends EndpointTable> = {
  readonly [Name in keyof Table as KeyOf<Table[Name]>]: RouteHandler;
};

/**
 * The route handlers of a table: each reads at most its row's `maxBytes`, parses the body against the row's schema and
 * decodes the path before the plugin's own code runs. Either refusal is a 4xx that did nothing, so an `idempotent` route
 * lets the same request id be sent again. What the handler answers is checked against the row's schema too, so a field the
 * contract does not name (a secret, say) never leaves the daemon.
 *
 * `restate` turns the plugin's own error into the refusal a client reads (an `ApiError` to throw instead); anything it
 * hands back unchanged is thrown as it was. It is told the route, for a log line.
 */
export function serveEndpoints<const Table extends EndpointTable>(
  table: Table,
  handlers: EndpointHandlers<Table>,
  restate: (error: unknown, route: string) => unknown = error => error,
): ServedEndpoints<Table> {
  const served: Record<string, RouteHandler> = {};
  for (const [name, row] of Object.entries(table)) {
    const handle = handlers[name] as unknown as (given: {
      readonly call: CallContext;
      readonly params: Readonly<Record<string, string>>;
      readonly body: unknown;
    }) => Promise<unknown>;
    served[row.key] = async call => {
      const params = decodedParameters(row, call);
      const body =
        row.request === undefined ? undefined : await parseBody(call.request, row.request, { maxBytes: row.maxBytes });
      const answer = await handle({ call, params, body }).catch((error: unknown) => {
        throw restate(error, row.key);
      });
      return isRaw(answer) ? answer[RAW] : jsonResponse(checkedAnswer(row.response, answer), row.status);
    };
  }
  return served as ServedEndpoints<Table>;
}

/**
 * The answer as its row names it. JSON leaves out a field that holds `undefined`, so such a field never refuses an answer: one
 * the schema does not take as it stands is judged once more as the JSON that would be sent.
 */
function checkedAnswer(schema: z.ZodType, answer: unknown): unknown {
  const asIs = schema.safeParse(answer);
  return asIs.success ? asIs.data : schema.parse(JSON.parse(JSON.stringify(answer) ?? 'null'));
}

const isRaw = (answer: unknown): answer is RawAnswer => typeof answer === 'object' && answer !== null && RAW in answer;

function decodedParameters(row: Endpoint, call: CallContext): Readonly<Record<string, string>> {
  const params: Record<string, string> = {};
  for (const [name, label] of Object.entries(row.names)) {
    const decoded = decodeParameter(call.params.get(name) ?? '');
    if (decoded === undefined || decoded === '')
      throw new ApiError(400, `the ${label} in the path is not usable`, `invalid_${label.replaceAll(' ', '_')}`);
    params[name] = decoded;
  }
  return params;
}

// ─── the app's and the CLI's half ─────────────────────────────────────────────────────────────────────────────────

type CallInit = NonNullable<Parameters<PluginClient['call']>[1]>;

/** What one call takes: the row's path parameters and body, required when the row has them, and a call's own options. */
export type EndpointInit<Row> = Omit<CallInit, 'params' | 'body'> &
  ([EndpointParameter<KeyOf<Row>>] extends [never]
    ? { readonly params?: undefined }
    : { readonly params: { readonly [Name in EndpointParameter<KeyOf<Row>>]: string } }) &
  (RequestOf<Row> extends z.ZodType ? { readonly body: z.input<RequestOf<Row>> } : { readonly body?: undefined });

/** One function per row: `lessons.startScan({ body })`. Its answer has been checked against the row's schema. */
export type EndpointsClient<Table extends EndpointTable> = {
  readonly [Name in keyof Table]: (
    ...init: Record<never, never> extends EndpointInit<Table[Name]>
      ? [init?: EndpointInit<Table[Name]>]
      : [init: EndpointInit<Table[Name]>]
  ) => Promise<z.output<ResponseOf<Table[Name]>>>;
};

/**
 * The table as functions over the plugin's guarded client, so no half writes a route key, a wrapper or a fake gateway of
 * its own. The body is sent as it was given: the daemon judges it, and its sentence is the one a person reads.
 */
export function endpointsClient<const Table extends EndpointTable>(
  table: Table,
  client: Pick<PluginClient, 'call'>,
): EndpointsClient<Table> {
  const calls: Record<string, (init?: CallInit) => Promise<unknown>> = {};
  for (const [name, row] of Object.entries(table))
    calls[name] = async init =>
      row.response.parse(await (init === undefined ? client.call(row.key) : client.call(row.key, init)));
  return Object.freeze(calls) as EndpointsClient<Table>;
}
