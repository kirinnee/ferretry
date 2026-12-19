import { createHmac, timingSafeEqual } from 'node:crypto';
import { type ApiResponse, BodyTooLargeError, type CallContext } from '@ferretry/kernel/contract';
import {
  HookIdSchema,
  type HookRecord,
  type PokeRequest,
  WEBHOOK_BODY_BYTES,
  WEBHOOK_EVENTS,
  WEBHOOK_RATE,
  WEBHOOK_REPLAY_MAX,
  type WebhookEvent,
} from '../../../contract/index.ts';

/** The three answers a delivery ever gets. No detail: a stranger learns nothing from which one it was but "accepted" or "no". */
const answer = (status: 204 | 401 | 413): ApiResponse => ({ status, headers: new Map(), body: '' });

export interface ReceiverDeps {
  /** The hook a delivery names, or `undefined`. */
  readonly hookOf: (hookId: string) => Promise<HookRecord | undefined>;
  /** The sealed signing secret of a hook, or `undefined`. Never returned to anyone. */
  readonly secretOf: (hookId: string) => Promise<string | undefined>;
  /** The edge: look at this repository now. Never throws, never waits. */
  readonly poke: (request: PokeRequest) => void;
  readonly nowMs: () => number;
}

const ALLOWED: ReadonlySet<string> = new Set(WEBHOOK_EVENTS);
const SIGNATURE = /^sha256=([0-9a-f]{64})$/u;
/** Rate-limit key for every id that names no hook, so strangers share one bucket and the map stays bounded. */
const UNKNOWN = 'unknown';

/** A branch name a poke may carry: the watch re-validates, this only drops what cannot be one. */
function branchOf(event: WebhookEvent, payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const p = payload as Record<string, unknown>;
  const object = (value: unknown): Record<string, unknown> | undefined =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  let name: unknown;
  if (event === 'push') name = typeof p.ref === 'string' ? p.ref.replace(/^refs\/heads\//u, '') : undefined;
  else if (event === 'pull_request') name = object(object(p.pull_request)?.head)?.ref;
  else if (event === 'check_suite') name = object(p.check_suite)?.head_branch;
  else if (event === 'check_run') name = object(object(p.check_run)?.check_suite)?.head_branch;
  else if (event === 'workflow_run') name = object(p.workflow_run)?.head_branch;
  return typeof name === 'string' && name.length > 0 && name.length <= 255 ? name : undefined;
}

/**
 * THE PUBLIC ROUTE'S HANDLER. Order matters and is the whole design:
 * 1. the hook id (shape; an unknown id has one shared rate bucket), 2. the size cap, 3. the HMAC over the RAW bytes with a
 * constant-time compare, 4. only then the hook's own rate limit (signed deliveries only), the event allow-list, the replay guard and the JSON parse. The payload is a hint at most: the
 * repository poked is the one the hook was REGISTERED for, never one the body names.
 */
export class WebhookReceiver {
  readonly #seen = new Map<string, true>();
  readonly #hits = new Map<string, number[]>();

  constructor(private readonly deps: ReceiverDeps) {}

  async handle(call: CallContext): Promise<ApiResponse> {
    const { request } = call;
    const asked = request.query.get('h')?.[0] ?? '';
    const shaped = HookIdSchema.safeParse(asked);
    const hook = shaped.success ? await this.deps.hookOf(shaped.data) : undefined;
    // An id that names no hook shares ONE bucket, so a flood of guesses spends nothing a real hook owns.
    if (hook === undefined) return this.#limited(UNKNOWN) ? answer(204) : answer(401);

    const declared = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > WEBHOOK_BODY_BYTES) return answer(413);
    let raw: string;
    try {
      raw = await request.text(WEBHOOK_BODY_BYTES);
    } catch (error) {
      return answer(error instanceof BodyTooLargeError ? 413 : 401);
    }

    const secret = await this.deps.secretOf(hook.hookId);
    const header = SIGNATURE.exec(request.headers.get('x-hub-signature-256') ?? '');
    if (secret === undefined || header === null) return answer(401);
    const expected = createHmac('sha256', secret).update(raw).digest();
    const given = Buffer.from(header[1] ?? '', 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return answer(401);

    // Signed by this hook's secret from here on. Nothing below can be reached by a stranger. Only a SIGNED delivery spends
    // the hook's budget, so unsigned posts at a known hook URL cannot starve the real ones.
    if (this.#limited(hook.hookId)) return answer(204);
    const event = request.headers.get('x-github-event') ?? '';
    if (!ALLOWED.has(event) || event === 'ping') return answer(204);
    if (this.#replayed(request.headers.get('x-github-delivery'))) return answer(204);
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return answer(204);
    }
    const branch = branchOf(event as WebhookEvent, payload);
    this.deps.poke({
      project: hook.project,
      owner: hook.owner,
      repo: hook.repo,
      ...(branch === undefined ? {} : { branch }),
      reason: 'other',
    });
    return answer(204);
  }

  /** At most `perWindow` deliveries per bucket per window; the excess is dropped quietly (still a 204). */
  #limited(bucket: string): boolean {
    const now = this.deps.nowMs();
    const recent = (this.#hits.get(bucket) ?? []).filter(at => now - at < WEBHOOK_RATE.windowMs);
    if (recent.length >= WEBHOOK_RATE.perWindow) {
      this.#hits.set(bucket, recent);
      return true;
    }
    recent.push(now);
    this.#hits.set(bucket, recent);
    if (this.#hits.size > WEBHOOK_REPLAY_MAX)
      for (const [key, list] of this.#hits)
        if (list.every(at => now - at >= WEBHOOK_RATE.windowMs)) this.#hits.delete(key);
    return false;
  }

  /** A bounded LRU of delivery ids; a missing id is treated as new. */
  #replayed(id: string | undefined): boolean {
    if (id === undefined || id === '' || id.length > 100) return false;
    if (this.#seen.has(id)) {
      this.#seen.delete(id);
      this.#seen.set(id, true);
      return true;
    }
    this.#seen.set(id, true);
    if (this.#seen.size > WEBHOOK_REPLAY_MAX) this.#seen.delete(this.#seen.keys().next().value as string);
    return false;
  }
}
