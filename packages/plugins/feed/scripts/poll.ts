/**
 * The model-feed POLLER (model-feed plan, "Sources"): reads the public model lists and writes the UNSIGNED feed body
 * `{ models, harnesses }` to a file. It holds no key and no token: its two sources are keyless (models.dev's
 * `api.json` and OpenRouter's public `/api/v1/models`), and a keyed list stays on the machine that owns the key.
 *
 *   bun packages/plugins/feed/scripts/poll.ts --out <file>        (or: node --experimental-strip-types … the same)
 *
 * It is DEPENDENCY-FREE on purpose, so the workflow's `poll` job installs nothing either. What it writes is UNTRUSTED
 * input to `sign.ts`, which re-checks every rule; nothing here is a security boundary, it only keeps a broken source
 * from producing a worse feed than the one already published: a source that fails, is not JSON, lacks a provider we
 * follow or yields no ids for one fails the run, so the previous feed stays.
 *
 * Feed keys are Ferretry's own model-catalog ids (`anthropic`, `openai`, `zai`, …), the same ids the picker already
 * names a login's catalog by, so Logins can read `feed.models(<catalog id>)` with no mapping of its own.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readCappedText } from '../../../std/src/capped-text.ts';
import { FEED_MAX_MODEL_IDS, MODEL_ID_PATTERN, PROVIDER_PATTERN } from '../contract/rules.ts';

export const MODELS_DEV_URL = 'https://models.dev/api.json';
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models';

/**
 * Each followed catalog and the models.dev provider that lists its models. The catalog ids are the ones in
 * `packages/plugins/logins/daemon/data/models/`; the right-hand names are models.dev's (the logins suggestions use the
 * same pairs). A catalog with no sign-in-free list anywhere (Antigravity, Kiro, Claude/ChatGPT sign-ins' own lists) is
 * not here and stays curated.
 */
export const FOLLOWED: Readonly<Record<string, string>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  deepseek: 'deepseek',
  kimi: 'moonshotai',
  minimax: 'minimax',
  zai: 'zai',
  qwen: 'alibaba',
  'google-gemini': 'google',
  mistral: 'mistral',
  xai: 'xai',
  'github-copilot': 'github-copilot',
  openrouter: 'openrouter',
  'vercel-ai-gateway': 'vercel',
};

/** One download may hold this many bytes before it is parsed (models.dev is ~7 MB today). */
export const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;

export type UnsignedFeed = {
  models: Record<string, string[]>;
  harnesses: Record<string, never>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The ids a models.dev provider lists (its `models` object's keys), or `undefined` when it has none to read. */
function modelsDevIds(document: Record<string, unknown>, provider: string): string[] | undefined {
  const entry = document[provider];
  if (!isRecord(entry) || !isRecord(entry.models)) return undefined;
  return Object.keys(entry.models);
}

/** OpenRouter's public list: `{ data: [{ id }] }`. */
export function openRouterIds(document: unknown): string[] | undefined {
  if (!isRecord(document) || !Array.isArray(document.data)) return undefined;
  return document.data.flatMap(item => (isRecord(item) && typeof item.id === 'string' ? [item.id] : []));
}

/** Sorted, unique, and only ids the feed's grammar takes. */
const clean = (ids: readonly string[]): string[] =>
  [...new Set(ids.filter(id => MODEL_ID_PATTERN.test(id)))].toSorted();

/**
 * Cuts the lists to the feed's total cap. Whole providers are never dropped: the largest list gives up its tail first,
 * so the small, well-known providers keep every id.
 */
export function capTotal(models: Record<string, string[]>, cap: number = FEED_MAX_MODEL_IDS): Record<string, string[]> {
  const out = Object.fromEntries(Object.entries(models).map(([key, ids]) => [key, [...ids]]));
  const total = () => Object.values(out).reduce((sum, ids) => sum + ids.length, 0);
  while (total() > cap) {
    const largest = Object.values(out).reduce((best, ids) => (ids.length > best.length ? ids : best), []);
    largest.pop();
  }
  return out;
}

/** Builds the unsigned feed from the two documents, or says in one sentence what is wrong with them. */
export function buildUnsigned(
  modelsDev: unknown,
  openRouter: unknown,
): { readonly ok: true; readonly feed: UnsignedFeed } | { readonly ok: false; readonly error: string } {
  if (!isRecord(modelsDev)) return { ok: false, error: 'models.dev did not answer a document of providers' };
  const models: Record<string, string[]> = {};
  for (const [catalog, provider] of Object.entries(FOLLOWED)) {
    if (!PROVIDER_PATTERN.test(catalog)) return { ok: false, error: `${catalog} is not a feed key` };
    const listed = modelsDevIds(modelsDev, provider);
    if (listed === undefined) return { ok: false, error: `models.dev has no models for ${provider} (${catalog})` };
    const extra = catalog === 'openrouter' ? openRouterIds(openRouter) : [];
    if (extra === undefined) return { ok: false, error: "OpenRouter's list is not a model list" };
    const ids = clean([...listed, ...extra]);
    if (ids.length === 0) return { ok: false, error: `no usable model ids for ${catalog}` };
    models[catalog] = ids;
  }
  return { ok: true, feed: { models: capTotal(models), harnesses: {} } };
}

/** GET a URL as JSON, capped and timed out. Rejects with a sentence that names the URL's host only. */
export async function getJson(url: string, fetcher: typeof fetch = fetch): Promise<unknown> {
  const host = new URL(url).host;
  const response = await fetcher(url, {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status !== 200) throw new Error(`${host} answered ${String(response.status)}`);
  const text = await readCappedText(response, MAX_DOWNLOAD_BYTES);
  if (text === undefined) throw new Error(`${host} answered more than ${String(MAX_DOWNLOAD_BYTES)} bytes`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${host} did not answer JSON`);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const at = argv.indexOf('--out');
  const out = at === -1 ? undefined : argv[at + 1];
  if (out === undefined || out === '') {
    process.stderr.write('usage: poll.ts --out <file>\n');
    return 64;
  }
  try {
    const [modelsDev, openRouter] = await Promise.all([getJson(MODELS_DEV_URL), getJson(OPENROUTER_URL)]);
    const built = buildUnsigned(modelsDev, openRouter);
    if (!built.ok) {
      process.stderr.write(`❌ ${built.error}\n`);
      return 1;
    }
    writeFileSync(out, `${JSON.stringify(built.feed)}\n`);
    const count = Object.values(built.feed.models).reduce((sum, ids) => sum + ids.length, 0);
    process.stdout.write(
      `✅ ${String(count)} model ids from ${String(Object.keys(built.feed.models).length)} providers\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`❌ ${error instanceof Error ? error.message : 'the poll failed'}\n`);
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
