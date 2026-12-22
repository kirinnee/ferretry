import type { z } from 'zod';

/**
 * ONE ROW PER ROUTE: its key, the body it takes and the answer it gives. A plugin writes its rows once, in its contract
 * (`export const LessonsEndpoints = endpoints({ … })`), and everything that used to repeat them reads the row instead: the
 * daemon half's body parser (`serveEndpoints`), and the app's and the CLI's client (`endpointsClient`).
 *
 * What a route REQUIRES OF ITS CALLER (minimum, caller, capability, audit, guard) is not here: it stays in the manifest,
 * one flat table a security review reads. The app also loads every manifest on first open, so a schema there would be
 * downloaded by a page that never uses it.
 */
export interface Endpoint<
  Key extends string = string,
  Request extends z.ZodType | undefined = z.ZodType | undefined,
  Response extends z.ZodType = z.ZodType,
> {
  /** Marks a row for the contract hash (§9.6), which counts a row's schemas as it counts a member route's. */
  readonly kind: 'endpoint';
  /** The manifest's route key, `'POST /v1/lessons/scan'`. */
  readonly key: Key;
  /** The body, for a route that takes one. */
  readonly request: Request;
  /** The most bytes of body the daemon reads; `0` for a row with no body, whose body is never read. */
  readonly maxBytes: number;
  readonly response: Response;
  /** The status of a plain answer; `200` unless the row says otherwise. */
  readonly status: number;
  /** What a path parameter is called in the sentence that refuses it. See {@link EndpointOptions.names}. */
  readonly names: Readonly<Record<string, string>>;
}

/** A plugin's rows, by the name its halves call them. */
// biome-ignore lint/suspicious/noExplicitAny: a table holds rows of any key, body and answer
export type EndpointTable = Readonly<Record<string, Endpoint<any, any, any>>>;

type SegmentNames<Path extends string> = Path extends `${infer Segment}/${infer Rest}`
  ? SegmentName<Segment> | SegmentNames<Rest>
  : SegmentName<Path>;
type SegmentName<Segment extends string> = Segment extends `:${infer Name}` ? Name : never;

/** The `:name` parameters of a route key: `'GET /v1/a/:id/b/:part'` → `'id' | 'part'`. */
export type EndpointParameter<Key extends string> = SegmentNames<Key>;

/** What {@link endpoint} takes beside the key. A row with a body MUST say how many bytes of it are read. */
export type EndpointOptions<Key extends string, Request extends z.ZodType | undefined, Response extends z.ZodType> = {
  readonly response: Response;
  readonly status?: number;
  /**
   * What a path parameter is called when it is refused: `{ id: 'proposal id' }` answers `the proposal id in the path is
   * not usable`, code `invalid_proposal_id`. Without one, `ferretId` is `ferret id`.
   */
  readonly names?: Readonly<Partial<Record<EndpointParameter<Key>, string>>>;
} & (Request extends z.ZodType
  ? { readonly request: Request; readonly maxBytes: number }
  : { readonly request?: undefined; readonly maxBytes?: undefined });

/** One row. A row that takes no body leaves `request` and `maxBytes` out; a row that takes one must give both. */
export function endpoint<const Key extends string, Response extends z.ZodType>(
  key: Key,
  options: EndpointOptions<Key, undefined, Response>,
): Endpoint<Key, undefined, Response>;
export function endpoint<const Key extends string, Request extends z.ZodType, Response extends z.ZodType>(
  key: Key,
  options: EndpointOptions<Key, Request, Response>,
): Endpoint<Key, Request, Response>;
export function endpoint(
  key: string,
  options: {
    readonly request?: z.ZodType | undefined;
    readonly maxBytes?: number | undefined;
    readonly response: z.ZodType;
    readonly status?: number;
    readonly names?: Readonly<Record<string, string | undefined>>;
  },
): Endpoint {
  const names: Record<string, string> = {};
  for (const [, name = ''] of key.matchAll(/\/:([^/]+)/g))
    names[name] = options.names?.[name] ?? name.replace(/[A-Z]/g, letter => ` ${letter.toLowerCase()}`);
  return Object.freeze({
    kind: 'endpoint',
    key,
    request: options.request,
    maxBytes: options.maxBytes ?? 0,
    response: options.response,
    status: options.status ?? 200,
    names: Object.freeze(names),
  });
}

/** A plugin's table of rows. Two rows for one route would make one of them a lie, so that is refused at load. */
export function endpoints<const Table extends EndpointTable>(table: Table): Table {
  const seen = new Set<string>();
  for (const { key } of Object.values(table)) {
    if (seen.has(key)) throw new TypeError(`two endpoints describe "${key}"`);
    seen.add(key);
  }
  return Object.freeze(table);
}
