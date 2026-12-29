/**
 * ONE APPROVAL FOR SEVERAL HELD EDITS (`POST /v1/config/confirm-set`, `POST /v1/config/discard-set`): what the owner drew on
 * one page is confirmed with ONE passkey touch, and nothing that was not on that page.
 *
 * - THE TOUCH IS BOUND TO THE LIST. The daemon makes the subject itself, from the list in the body ({@link confirmSetSubject}:
 *   the entries sorted, one digest, a word in front), never from anything the body says about it. A passkey proved for
 *   that subject opens THIS list and nothing else; a proof for one file (no subject) or for another list does not open it,
 *   and a proof for the list does not open a single confirm. The act is opened through Gate (`Admission.openConfigSetAct`):
 *   the kernel is a leaf and does not call Gate's act itself. An absent or throwing Admission refuses.
 * - LOOK FIRST, THEN CLAIM. Before a proof is asked for or taken, each file is looked at: is it still held at THIS etag, may
 *   this device change it (`judgeConfigAccess` per file stays as it is: `warden.yaml` asks `warden`, `browsers.yaml` asks
 *   `browser`), is it one that is only ever confirmed alone. When nothing is left to confirm, no touch is asked and none is spent.
 * - INSIDE THE ACT each file goes through `writer.confirm` as it does alone: its path and its FULL etag, matched in the
 *   writer's own queue. A file that moved after the page was drawn is `changed`, never confirmed. The act closes in a `finally`.
 * - SOME STAY ALONE: `accounts.yaml` (a lasting choice made in the owner's name), `gate.yaml` (what always asks), a hold that says it cannot be allowed here.
 *   They are answered per file and confirmed by no list.
 * - ONE BAD FILE NEVER STOPS THE OTHERS, and nothing is rolled back: the answer names, per file, what happened. It names
 *   files and outcomes only, never a sentence of what changed and never a value.
 *
 * No path twice in one list, at most {@link CONFIRM_SET_MAX} files. Pure where it can be: the decisions are functions of the
 * held list, so a test needs no daemon.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Admission, ConfigAct, ConfigAccessVerdict } from '../../contract/bound.ts';
import { parseBody } from '../../contract/body.ts';
import { ApiError, errorResponse, jsonResponse } from '../../contract/http.ts';
import type { ConfigFilesWriter, HeldConfig } from '../../contract/ports.ts';
import type { RouteHandler } from '../../contract/route.ts';
import { currentActor, currentStanding } from '../call-scope.ts';
import { cannotBeAllowed } from './held-for-agents.ts';

/** The most files one list holds. */
export const CONFIRM_SET_MAX = 12;

/**
 * The files confirmed ALONE, never by a list: `accounts.yaml` (a lasting choice made in the owner's name, and how strong a yes for a
 * sign-in must be) and `gate.yaml` (who may do what, the devices, the security settings). A list opens ONE act for all of its files,
 * so a file that always asks its own passkey must never ride one (owner order 2026-12-28, point 170). Gate keeps the same two names as
 * `NEVER_ON_THE_MINUTE_FILES`, and a row holds them equal.
 */
export const ALONE_FILES: ReadonlySet<string> = new Set(['accounts.yaml', 'gate.yaml']);

const ItemSchema = z.strictObject({ path: z.string().min(1), etag: z.string().min(1) });
/** The body of both set routes: the list the page drew, each file with the etag it drew. */
const ConfirmSetBodySchema = z
  .strictObject({ items: z.array(ItemSchema).min(1).max(CONFIRM_SET_MAX) })
  .refine(body => new Set(body.items.map(item => item.path)).size === body.items.length, {
    message: 'a list names each file once',
  });
export type ConfirmSetItem = z.infer<typeof ItemSchema>;

/**
 * What happened to one file of a list. `confirmed`/`discarded` is the act; the rest is why not, in words the page says as
 * they are: `changed` (it moved after the page was drawn), `gone` (nothing is held at that path any more), `alone` (this
 * file is confirmed on its own), `cannot` (it says it cannot be allowed here), `refused` (this device may not change it).
 */
const CONFIRM_SET_OUTCOMES = ['confirmed', 'discarded', 'changed', 'gone', 'alone', 'cannot', 'refused'] as const;
type ConfirmSetOutcome = (typeof CONFIRM_SET_OUTCOMES)[number];

interface ConfirmSetResult {
  readonly path: string;
  readonly outcome: ConfirmSetOutcome;
}

/** The subject a list's passkey touch is bound to: made by the daemon from the sorted list, with a word in front. */
export function confirmSetSubject(items: readonly ConfirmSetItem[]): string {
  const lines = items.map(item => `${item.path}@${item.etag}`).sort();
  return `confirm-set:v1:${createHash('sha256').update(lines.join('\n')).digest('hex')}`;
}

/**
 * The order the files of a list are confirmed in: a login before what names it, components before the profiles that
 * contain them, runtimes last, so a half that stays when one fails is the harmless half.
 */
export function rankOf(path: string): number {
  if (path.startsWith('logins/')) return 0;
  if (path.startsWith('profiles/')) return 2;
  if (path.startsWith('runtimes/')) return 3;
  return path.includes('/') ? 1 : 4;
}

/** What the set routes need from the config layer: the same pieces the single routes use. */
export interface ConfirmSetSources<T extends { readonly path: string }> {
  readonly writer: () => ConfigFilesWriter;
  readonly admission: () => Admission | undefined;
  readonly resolve: (path: string) => T | undefined;
  readonly judge: (target: T, act: ConfigAct) => ConfigAccessVerdict;
  /** About to decide a list: notes who made each file and answers what to call with the results (the ferret is told once). */
  readonly deciding?: (
    items: readonly ConfirmSetItem[],
  ) => (results: readonly { readonly path: string; readonly outcome: string }[]) => void;
}

const refusedHere = (path: string): ApiError =>
  new ApiError(400, `not a Ferretry configuration file: ${path}`, 'invalid_request');

/** Why a file is not confirmed by a list, from what is held NOW; undefined when it may go on. */
function lookAt<T extends { readonly path: string }>(
  item: ConfirmSetItem,
  held: readonly HeldConfig[],
  sources: ConfirmSetSources<T>,
  act: ConfigAct,
): { readonly held?: HeldConfig; readonly outcome?: ConfirmSetOutcome } {
  const target = sources.resolve(item.path);
  if (target === undefined) throw refusedHere(item.path);
  const current = held.find(entry => entry.path === item.path);
  if (current === undefined) return { outcome: 'gone' };
  if (current.etag !== item.etag) return { outcome: 'changed' };
  if (ALONE_FILES.has(item.path) && act === 'confirm') return { outcome: 'alone' };
  if (act === 'confirm' && current.sentences.some(cannotBeAllowed)) return { outcome: 'cannot' };
  // The same asks as a confirm, with no passkey of their own (`discard`): may this device change this file at all.
  if (!sources.judge(target, act === 'confirm' ? 'discard' : act).allowed) return { outcome: 'refused' };
  return { held: current };
}

/** The answer: one line per file in the order sent, and the paths that were put into effect (what the audit names). */
function answer(results: readonly ConfirmSetResult[], act: 'confirm' | 'discard') {
  const done = act === 'confirm' ? 'confirmed' : 'discarded';
  const paths = results.filter(result => result.outcome === done).map(result => result.path);
  return jsonResponse({ results, [done]: paths, count: paths.length });
}

/** `POST /v1/config/confirm-set`. */
export function confirmSetHandler<T extends { readonly path: string }>(sources: ConfirmSetSources<T>): RouteHandler {
  return async call => {
    const { items } = await parseBody(call.request, ConfirmSetBodySchema);
    const told = sources.deciding?.(items);
    const writer = sources.writer();
    const held = writer.held();
    const looked = items.map(item => ({ item, ...lookAt(item, held, sources, 'confirm') }));
    const left = looked.filter(entry => entry.held !== undefined);
    const results = new Map<string, ConfirmSetOutcome>(
      looked.flatMap(entry => (entry.outcome === undefined ? [] : [[entry.item.path, entry.outcome] as const])),
    );
    const inOrder = (): ConfirmSetResult[] =>
      items.map(item => ({ path: item.path, outcome: results.get(item.path) ?? 'gone' }));
    // NOTHING LEFT: no touch asked, none spent.
    if (left.length === 0) return answer(inOrder(), 'confirm');
    const admission = sources.admission();
    let opened: ReturnType<NonNullable<Admission['openConfigSetAct']>> | undefined;
    try {
      opened = admission?.openConfigSetAct?.({
        subject: confirmSetSubject(items),
        actor: currentActor(),
        standing: currentStanding(),
      });
    } catch {
      opened = undefined;
    }
    if (opened === undefined)
      return errorResponse(
        403,
        'this daemon could not check what this caller may do, so nothing was changed',
        'forbidden',
      );
    if (!opened.allowed) return opened.response;
    try {
      for (const entry of [...left].sort((a, b) => rankOf(a.item.path) - rankOf(b.item.path))) {
        const target = sources.resolve(entry.item.path);
        // Inside the act the per-file judge takes no proof of its own: the act's one touch covers it.
        if (target === undefined || !sources.judge(target, 'confirm').allowed) {
          results.set(entry.item.path, 'refused');
          continue;
        }
        const confirmed = entry.held !== undefined && (await writer.confirm(entry.held.id));
        results.set(entry.item.path, confirmed ? 'confirmed' : 'changed');
      }
    } finally {
      opened.end();
    }
    const decided = inOrder();
    told?.(decided);
    return answer(decided, 'confirm');
  };
}

/** `POST /v1/config/discard-set`: the same list, no passkey (it only tightens), the same etag rule, never a ferret. */
export function discardSetHandler<T extends { readonly path: string }>(sources: ConfirmSetSources<T>): RouteHandler {
  return async call => {
    const { items } = await parseBody(call.request, ConfirmSetBodySchema);
    const told = sources.deciding?.(items);
    const writer = sources.writer();
    const held = writer.held();
    const results = new Map<string, ConfirmSetOutcome>();
    for (const item of items) {
      const looked = lookAt(item, held, sources, 'discard');
      if (looked.held === undefined) {
        results.set(item.path, looked.outcome ?? 'gone');
        continue;
      }
      results.set(item.path, (await writer.discard(looked.held.id)) ? 'discarded' : 'changed');
    }
    const decided = items.map(item => ({ path: item.path, outcome: results.get(item.path) ?? 'gone' }));
    told?.(decided);
    return answer(decided, 'discard');
  };
}
