/**
 * The steps every creative tool shares, so a picture, a voiceover, a sound effect and a song all stand under ONE
 * ledger, ONE daily cap and ONE queue. A tool prices its own call and fetches its own file; this file does the money:
 *
 *   1. the daily cap refuses; a call over the ask threshold raises an ask and waits for the owner (nothing is sent).
 *   2. the spend is RESERVED in the ledger before the provider is called, and given back only when it definitely billed
 *      nothing (refused, 401/403/429, any other 4xx). A timeout, a dropped connection, a 5xx or an unreadable answer may
 *      have been billed, so it stays counted: money that may be spent is money recorded, whatever happens next.
 *   3. the tool's `run` is called; its failure becomes one answer that says what is counted.
 *
 * Every tool call runs one at a time through ONE queue, so two ferrets asking together (even for different tools) cannot
 * both pass the same day's cap.
 */
import { createHash } from 'node:crypto';
import type { FetchPort } from '@ferretry/kernel/contract';
import {
  type MicroUsd,
  type PriceSource,
  type ResolvedCreateConfig,
  type SpendRecord,
  type SpendTool,
  usdWords,
} from '../../contract/index.ts';
import { type FalFailure, isFailure, readPrice } from './fal.ts';
import type { LiveRate } from '../../contract/index.ts';
import {
  approvalFor,
  askThreshold,
  type ClosedWhy,
  dayOf,
  judgeSpend,
  type SpendAsks,
  type SpendLedger,
} from './spend.ts';

/** What happened to an ask that ended with no approval, in a sentence that completes "the owner's approval (A3) …". */
const CLOSED_WORDS: Readonly<Record<ClosedWhy, string>> = {
  expired: 'closed without an answer (it expired)',
  withdrawn: 'was withdrawn before the owner answered it',
  superseded: 'was replaced by a newer ask before the owner answered it',
  'source-gone': 'was closed because Create’s spend approvals were switched off or are no longer registered',
  dismissed: 'was dismissed without an answer',
  approved: 'was closed as approved elsewhere, so it holds no approval from the owner',
  refused: 'was closed as refused, so nothing was approved',
  'changes-asked': 'was closed with changes asked, so nothing was approved',
  'not-now': 'was closed as not now, so nothing was approved',
  answered: 'was closed by the system as answered, but holds no approval from the owner',
  gone: 'could not be read; it may be unavailable or no longer on the board',
  unknown: 'closed without an approval',
};

export interface ToolAnswer {
  readonly text: string;
  readonly isError?: boolean;
}

/** Hands a made file to a ferret's media folder and answers its media-relative name, or `undefined` when it could not be placed. */
export type DeliverMedia = (ferret: string, name: string, bytes: Uint8Array) => Promise<string | undefined>;

export const refusal = (text: string): ToolAnswer => ({ text, isError: true });
export const failed = (failure: FalFailure): ToolAnswer => refusal(`Not made: ${failure.sentence}.`);

/** Runs its work after every earlier call has ended, whatever became of them. */
export type Serial = <T>(work: () => Promise<T>) => Promise<T>;

export function serialQueue(): Serial {
  let running: Promise<unknown> = Promise.resolve();
  return async work => {
    // `running` never rejects (it holds the previous call's end, caught), so one handler is enough.
    const turn = running.then(work);
    running = turn.catch(() => undefined);
    return await turn;
  };
}

/** A request's identity: the tool and what it asks for, nothing about who. The same words with the same settings are one request. */
export function requestDigest(tool: SpendTool, parts: Readonly<Record<string, string | number | boolean>>): string {
  const body = Object.keys(parts)
    .sort()
    .map(key => `${key}=${String(parts[key])}`);
  return createHash('sha256')
    .update([tool, ...body].join('\0'))
    .digest('hex')
    .slice(0, 16);
}

export interface PaidDeps {
  readonly config: () => ResolvedCreateConfig;
  readonly ledger: SpendLedger;
  readonly asks: SpendAsks;
  readonly now: () => Date;
}

export interface PaidJob<T extends object> {
  readonly tool: SpendTool;
  /** The model's short name as the ledger keeps it. */
  readonly model: string;
  /** Said first on the cost line: what was made (`flux-schnell`, `flash voice`, `sound effect, 5 s`). */
  readonly label: string;
  readonly ferret: string;
  readonly request: string;
  readonly cost: MicroUsd;
  readonly priced: PriceSource;
  /** The provider said in a sentence: `fal`, `ElevenLabs`. */
  readonly provider: string;
  /** What the owner is asked to pay for (`one picture`, `a voiceover`). */
  readonly what: string;
  /** What the owner reads under the ask: `Prompt` or `Text`, and the ferret's own words. */
  readonly promptLabel: string;
  readonly prompt: string;
  /** What to do instead when the owner declines. */
  readonly cheaper: string;
  readonly run: () => Promise<T | FalFailure>;
}

export type Paid<T extends object> =
  | {
      readonly ok: true;
      readonly value: T;
      /** The line reserved in the ledger before the run: a job that is refunded later gives back exactly this. */
      readonly reservation: SpendRecord;
      /** `$0.03 (fal’s price; $0.05 of $5.00 spent today)`: for "paid for" in a sentence. */
      readonly paid: string;
      /** `flux-schnell · $0.03 · $0.05 of $5.00 today`: the line the ferret pastes first. */
      readonly costLine: string;
    }
  | { readonly ok: false; readonly answer: ToolAnswer };

const end = (answer: ToolAnswer): { readonly ok: false; readonly answer: ToolAnswer } => ({ ok: false, answer });

export async function paidCall<T extends object>(deps: PaidDeps, job: PaidJob<T>): Promise<Paid<T>> {
  const config = deps.config();
  const day = dayOf(deps.now(), config.timeZone);
  const facts = await deps.ledger.facts(day, job.request, job.ferret);
  const verdict = judgeSpend(job.cost, facts, config);
  if (verdict.kind === 'refuse') return end(refusal(`Not sent: ${verdict.sentence}`));
  // A rejected request asks again at any price: a cheap call of a contested request goes through the same ask path.
  const standing = verdict.kind === 'ask' ? undefined : await deps.ledger.standing(job.ferret, job.request);
  if (verdict.kind === 'ask' || standing?.held === true || standing?.undecided === true) {
    const approval = await approvalFor(
      deps.asks,
      {
        tool: job.tool,
        ferret: job.ferret,
        request: job.request,
        receiptSequence: facts.receiptSequence,
        cost: job.cost,
        model: job.model,
        what: job.what,
        threshold: verdict.kind === 'ask' ? verdict.threshold : askThreshold(config),
        ...(verdict.kind === 'ask' ? {} : { below: true as const }),
        promptLabel: job.promptLabel,
        prompt: job.prompt,
      },
      deps.ledger,
    );
    if (approval.kind === 'unavailable') return end(refusal(`Not sent: ${approval.sentence}.`));
    if (approval.kind === 'declined')
      return end(
        refusal(
          `Not sent: the owner declined to spend ${usdWords(job.cost)} on ${job.what}. ${job.cheaper} instead of the same request.`,
        ),
      );
    if (approval.kind === 'closed')
      return end(
        refusal(
          `Not sent: the owner's approval (${approval.ask}) for ${job.what} at ${usdWords(job.cost)} ${CLOSED_WORDS[approval.why]}, so nothing was spent and this same request is not asked again. ${job.cheaper} instead of the same request: a changed request asks the owner afresh.`,
        ),
      );
    if (approval.kind === 'renewed')
      return end({
        text: `Not sent: the previous approval ${CLOSED_WORDS[approval.why]}. A fresh ask (${approval.ask}) was raised for ${job.what} at ${usdWords(job.cost)}. Nothing was spent. Only this fresh ask's approval permits the call; when the owner answers, call ${job.tool} again with exactly the same arguments.`,
      });
    if (approval.kind === 'waiting' && approval.held === true)
      return end({
        text: `Not sent yet: the owner rejected this same request earlier, so ${job.what} at ${usdWords(job.cost)} needs their approval again, whatever the price. An ask (${approval.ask}) is waiting. Nothing was spent. When they answer, call ${job.tool} again with exactly the same arguments.`,
      });
    if (approval.kind === 'waiting')
      return end({
        text: `Not sent yet: ${job.what} costs ${usdWords(job.cost)}, over the owner's limit for one call, so an ask (${approval.ask}) is waiting for their approval. Nothing was spent. When they answer, call ${job.tool} again with exactly the same arguments.`,
      });
  }

  // Reserve the spend, then send. Only a definite no-charge gives the reservation back.
  const reservation: SpendRecord = {
    at: deps.now().toISOString(),
    day,
    tool: job.tool,
    model: job.model,
    ferret: job.ferret,
    microUsd: job.cost,
    priced: job.priced,
    request: job.request,
  };
  await deps.ledger.record(reservation);
  const made = await job.run();
  if (isFailure(made)) {
    if (made.noCharge === true) {
      await deps.ledger.refund(reservation);
      return end(failed(made));
    }
    return end(
      refusal(
        `Not made: ${made.sentence}. ${job.provider} may have billed it, so ${usdWords(job.cost)} still counts toward today's limit.`,
      ),
    );
  }
  const spentToday = facts.spentToday + job.cost;
  const dailyCap = usdWords(Math.round(config.limits.dailyUsd * 1_000_000));
  return {
    ok: true,
    value: made,
    reservation,
    costLine: `${job.label} · ${usdWords(job.cost)} · ${usdWords(spentToday)} of ${dailyCap} today`,
    paid: `${usdWords(job.cost)} (${job.priced === 'fal' ? 'fal’s price' : 'the listed price'}; ${usdWords(spentToday)} of ${dailyCap} spent today)`,
  };
}

// ─── fal's storage ───────────────────────────────────────────────────────────────────────────────────────────────

/** The longest file Create will take from fal's CDN, whatever the chat can show. */
const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** fal's CDN, over https, and nothing else: the one place a made file is fetched from, with no key on the request. */
export function isFalCdn(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && host.endsWith('.fal.media')
    );
  } catch {
    return false;
  }
}

/** Why a made file was not taken: a sentence, and whether its host was refused (every retry is refused the same way). */
export interface Unfetched {
  readonly why: string;
  readonly hostRefused?: true;
  /** True when asking again cannot help (the file is too large, or is not what was asked for). */
  readonly permanent?: true;
}

/**
 * The answer when a made, PAID file could not be fetched. A refused host is the same on every retry and every retry is
 * charged again, so the ferret is told NOT to retry; any other failure keeps the "try again, charged again" line.
 */
export const unfetched = (noun: string, paid: string, got: Unfetched): ToolAnswer =>
  refusal(
    got.hostRefused === true
      ? `The ${noun} was made and paid for (${paid}), but it could not be fetched: ${got.why}. The result was paid for and could not be fetched. Do NOT retry: a retry would be charged again and be refused the same way. Tell the owner.`
      : `The ${noun} was made and paid for (${paid}), but ${got.why}. Nothing more was spent; try the same request again and it will be charged again.`,
  );

/** A body read to its end, or `too-large` the moment more than `maxBytes` has arrived (the rest is never read). */
async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | 'too-large'> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** Whose storage a made file may come from: its name for a sentence, and the one test a link must pass. */
export interface Store {
  readonly name: string;
  readonly allows: (url: string) => boolean;
}
const FAL_STORE: Store = { name: 'fal', allows: isFalCdn };

/** One file from fal's storage, of one of the `types` asked for, or why it was not taken. */
export async function download(
  fetcher: FetchPort,
  url: string,
  types: readonly string[],
  noun: 'picture' | 'sound' | 'video',
  limits: { readonly maxBytes: number; readonly timeoutMs: number } = {
    maxBytes: MAX_DOWNLOAD_BYTES,
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
  },
  store: Store = FAL_STORE,
): Promise<{ readonly bytes: Uint8Array; readonly type: string } | Unfetched> {
  if (!store.allows(url))
    return { why: `the ${noun} was not on ${store.name}’s own storage, so it was not fetched`, hostRefused: true };
  try {
    const response = await fetcher.request(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(limits.timeoutMs),
    });
    if (!response.ok) return { why: `${store.name}’s storage answered ${response.status}` };
    const declared = Number(response.headers.get('content-length') ?? 0);
    if (declared > limits.maxBytes) return { why: `the ${noun} is larger than Create will fetch`, permanent: true };
    // The cap holds while the body comes down (a missing or wrong Content-Length proves nothing): past it the read stops.
    const bytes = await readCapped(response.body, limits.maxBytes);
    if (bytes === 'too-large') return { why: `the ${noun} is larger than Create will fetch`, permanent: true };
    if (bytes.byteLength === 0) return { why: `${store.name}’s storage sent an empty file` };
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!types.includes(type)) return { why: `what ${store.name}’s storage sent was not a ${noun}`, permanent: true };
    return { bytes, type };
  } catch {
    return { why: `the ${noun} could not be fetched from ${store.name}’s storage` };
  }
}

/** One line, no control characters, ≤ 200: the words of a picture, or the title of a player. */
export const altOf = (text: string): string => {
  const line = text
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return line.length <= 200 ? line : `${line.slice(0, 199)}…`;
};

/** What was made, as Durian Markdown draws it: a picture by its own line, a sound or a film by its part. The words lose the signs that would end them. */
export const shownAs = (kind: 'picture' | 'audio' | 'video', words: string, file: string): readonly string[] =>
  kind === 'picture'
    ? [`![${words.replace(/[\\[\]`]/gu, ' ')}](media:${file})`]
    : [`\`\`\`${kind} src="media:${file}" title="${words.replace(/["\\`]/gu, "'")}"`, '```'];

export const kib = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** fal's own rate for an endpoint (`live`, absent when fal gave none), or the answer that ends the call. */
export type Rate =
  | { readonly kind: 'rate'; readonly live: LiveRate | undefined }
  | { readonly kind: 'end'; readonly answer: ToolAnswer };

export async function falRate(secrets: Parameters<typeof readPrice>[0], endpoint: string): Promise<Rate> {
  const live = await readPrice(secrets, endpoint);
  return live !== undefined && isFailure(live) ? { kind: 'end', answer: failed(live) } : { kind: 'rate', live };
}
