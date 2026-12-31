import {
  INPUT_DEFAULT_EXPIRY_SECONDS,
  type InputRaise,
  type InputTarget,
  type InputTargetFacts,
  type SecretRow,
  type SecretRowResult,
} from '../../../contract/index.ts';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import { digestFacts } from './digest.ts';
import type { PushSubject } from './borrowed.ts';
import type { FinishOptions } from './finish-options.ts';
import { InputRequestError } from './errors.ts';
import type { Held, InputRequestServiceDependencies } from './service.ts';
import type { InputAudit, InputFieldValue, InputTargetPort } from './ports.ts';
import {
  INPUT_ERROR_CODES,
  INPUT_JOURNAL_EVENT_TYPES,
  INPUT_PLAIN_VALUE_NOTICE,
  type InputActor,
  type InputAgentView,
  type InputAuditDetail,
  type InputAuditEvent,
  type InputDeliverBody,
  type InputDeliverResult,
  type InputEvent,
  type InputReason,
  type InputRequest,
  type InputRequestField,
  inputValueProblem,
  unpadInputValue,
} from './wire.ts';

/**
 * A CARD OF MANY SECRETS AND ORDINARY ROWS (docs/input-requests.md, "Typed secrets and ordinary rows on one card").
 *
 * One input request, one agenda card, up to 12 rows. A SECRET row is typed by the owner and written straight to the Vault
 * by the same one-turn `putIf` a secure paste uses (`SecretStoreTarget`), one row at a time; the value is in no result, no
 * journal event, no audit line, no error and no message to the ferret. An ORDINARY row is a plain answer the ferret is
 * told. What each secret row came to is a status, `saved`, `replaced`, `not_given` or `refused`, kept on the request, so a
 * second press after a half-done one writes only the rows that are not yet written and never writes one twice.
 *
 * It lives here and not in `service.ts` so the 3,700-line class gains only the few lines that route a `secrets` target
 * here; the request, its card, its journal, its sweep and its finish are still the service's own (`SetHost`).
 */

const SET_TITLE = 'Needs secrets';
const SET_ASK = 'Type each secret below; each goes straight to the Vault. The request stays open until you finish.';
/** The words that stand under one row of a typed secret card: they are TRUE (docs/secrets.md: a ferret may use a stored secret). */
const ONE_VALUE_SENTENCE = 'One row takes one value: paste one value here, not a whole file.';
const CHANGED_SENTENCE =
  'This name changed since the request was drawn, so nothing was saved for it. Look at the request again and press Save.';
const NOT_TICKED_SENTENCE =
  'A value with this name exists and "Replace it" was not ticked, so nothing was saved for it.';
const UNCERTAIN_SENTENCE =
  'The store stopped while writing this one: it may or may not hold the value now. Check it in Settings.';
const GONE_SENTENCE = 'The secret store could not take this one, so nothing was saved for it.';
const GUARD_SENTENCE = 'This one was refused by the store, so nothing was saved for it.';
const TOO_SHORT_OR_LONG = 'This value cannot be saved (too short or too long), so nothing was saved for it.';

/** What this module reads of the service (`InputRequestService` is one): its request map, journal, audit, finish and view. Nothing else. */
export interface SetHost {
  readonly deps: InputRequestServiceDependencies;
  readonly held: Map<string, Held>;
  /** The card's push is made INSIDE the raise, before the request is held: `pushSubjectOf` reads this meanwhile. */
  readonly raising: Map<string, { readonly sessionId: string; readonly subject: PushSubject }>;
  sweep(): Promise<void>;
  guardRate(sessionId: string, target: InputTarget, now: number): void;
  noteRaise(sessionId: string, now: number): void;
  journal(
    request: InputRequest,
    kind: keyof typeof INPUT_JOURNAL_EVENT_TYPES,
    reason?: InputReason,
    submitted?: boolean,
    deliveryId?: string,
  ): Promise<void>;
  record(
    request: InputRequest,
    event: InputAuditEvent,
    actor: Parameters<InputAudit['record']>[0]['actor'],
    detail: InputAuditDetail,
  ): Promise<void>;
  finish(
    held: Held,
    state: 'delivered' | 'refused' | 'expired' | 'cancelled',
    reason: InputReason | undefined,
    by: InputActor | undefined,
    options: FinishOptions,
  ): Promise<void>;
  view(held: Held): InputAgentView;
  /** The list of open requests holds a new state: every open page is told to read it (the ask alone is announced before the list holds it). */
  moved(): void;
  auditOf(request: InputRequest): InputAuditDetail;
}

type SecretRowOf = Extract<SecretRow, { readonly kind: 'secret' }>;
type SetFacts = Extract<InputTargetFacts, { readonly kind: 'secrets' }>;

const isSecretRow = (row: SecretRow): row is SecretRowOf => row.kind === 'secret';

/** The card's fields as the owner's list reads them: each row's id, a label and its sensitivity. A plain row is red, always. */
function fieldsOfRows(rows: readonly SecretRow[]): InputRequestField[] {
  return rows.map(row =>
    isSecretRow(row)
      ? { id: row.id, label: row.name, sensitivity: 'secret' as const }
      : {
          id: row.id,
          label: row.label,
          sensitivity: 'plain' as const,
          risk: { level: 'red' as const, reason: INPUT_PLAIN_VALUE_NOTICE },
        },
  );
}

/**
 * LOOKS AT EVERY SECRET ROW'S PLACE: for each, whether the scoped name already holds a value, and whether a narrower name
 * would hide a wider one the owner has. The store answers as it does for a secure paste (`SecretStoreTarget.observe`), so the
 * place a row names is resolved from who asked, never from the ferret's words. One that cannot be looked at refuses the card.
 */
async function observeSet(
  port: InputTargetPort,
  sessionId: string,
  rows: readonly SecretRow[],
): Promise<{ readonly ok: true; readonly facts: SetFacts } | { readonly ok: false; readonly sentence: string }> {
  const seen: SetFacts['rows'] = [];
  for (const row of rows.filter(isSecretRow)) {
    const looked = await port.observe(sessionId, placeOf(row), []);
    if (!looked.ok || looked.facts.kind !== 'secret')
      return {
        ok: false,
        sentence: `Ferretry could not look at where the secret ${row.name} would be saved, so it did not ask the owner`,
      };
    const own = looked.facts;
    // A narrower place hides the wider one for these ferrets only: say it when the wider one exists.
    let hides = false;
    if (own.scope !== undefined) {
      const wide = await port.observe(sessionId, { kind: 'secret', key: row.name, scope: 'machine' }, []);
      hides = wide.ok && wide.facts.kind === 'secret' && wide.facts.exists;
    }
    seen.push({
      id: row.id,
      name: own.name,
      exists: own.exists,
      ...(own.scope === undefined ? {} : { scope: own.scope }),
      ...(own.scopeId === undefined ? {} : { scopeId: own.scopeId }),
      ...(hides ? { hides: true as const } : {}),
    });
  }
  return { ok: true, facts: { kind: 'secrets', rows: seen } };
}

const placeOf = (row: SecretRowOf): Extract<InputTarget, { readonly kind: 'secret' }> => ({
  kind: 'secret',
  key: row.name,
  ...(row.scope === undefined ? {} : { scope: row.scope }),
});

/** The card looks at its rows' places again (a card opened a while ago may show what is no longer there): it redraws from the facts, empty. */
export async function reobserveSet(host: SetHost, held: Held): Promise<void> {
  const { request } = held;
  if (request.target.kind !== 'secrets') return;
  const looked = await observeSet(host.deps.target, request.sessionId, request.target.rows).catch(() => undefined);
  if (looked?.ok !== true) return;
  held.request = { ...request, observed: looked.facts, observedDigest: digestFacts(looked.facts) };
}

/** THE ONE RAISE of a card of rows. Nothing in `raise` was observed; the card shows what the daemon looked at. */
export async function raiseSet(host: SetHost, sessionId: string, raise: InputRaise): Promise<InputAgentView> {
  const target = raise.target;
  if (target.kind !== 'secrets') throw new InputRequestError('bad_request', 'this is not a request of secrets');
  await host.sweep();
  const now = host.deps.clock.now();
  host.guardRate(sessionId, target, now);
  const seen = await observeSet(host.deps.target, sessionId, target.rows);
  if (!seen.ok) throw new InputRequestError('bad_request', seen.sentence);
  const requestId = host.deps.ids.requestId();
  unsureOf.delete(requestId);
  const expiresAt = new Date(now + (raise.expiresInSeconds ?? INPUT_DEFAULT_EXPIRY_SECONDS) * 1000).toISOString();
  host.raising.set(requestId, { sessionId, subject: 'other' });
  const card = await host.deps.agenda
    .raise(sessionId, {
      requestId,
      title: SET_TITLE,
      ask: SET_ASK,
      prompt: raise.prompt,
      blocking: raise.blocking ?? true,
      expiresAt,
      ...(raise.chain === undefined ? {} : { chain: raise.chain }),
    })
    .finally(() => host.raising.delete(requestId));
  if (!card.ok) throw new InputRequestError('unavailable', card.message);
  const fields = fieldsOfRows(target.rows);
  const request: InputRequest = {
    id: requestId,
    sessionId,
    agendaItemId: card.id,
    target,
    prompt: raise.prompt,
    sensitivity: 'secret',
    fields,
    submit: raise.submit,
    raisedAt: new Date(now).toISOString(),
    expiresAt,
    ...(raise.chain === undefined ? {} : { chain: raise.chain }),
    observed: seen.facts,
    observedDigest: digestFacts(seen.facts),
    state: 'pending',
  };
  try {
    await host.journal(request, 'requested');
  } catch {
    await host.deps.agenda.close(sessionId, card.id, 'Input request could not be recorded.');
    throw new InputRequestError('unavailable', 'Ferretry could not record the request, so it did not ask the owner');
  }
  host.held.set(requestId, {
    request,
    names: [target.key],
    checkFailures: 0,
    rebinds: 0,
    deliveries: new Map(),
    waiters: new Set(),
    upgraded: new Set(),
  });
  host.noteRaise(sessionId, now);
  host.moved();
  // A cut-off write's note outlives its card only until the next card is raised: what the daemon no longer holds is dropped here.
  for (const id of unsureOf.keys()) if (!host.held.has(id)) unsureOf.delete(id);
  await host.record(request, 'input.requested', { kind: 'agent' }, host.auditOf(request));
  return host.view(host.held.get(requestId) as Held);
}

/** What the owner's press carried, checked: the secret values by row, the ordinary answers by row. Never kept past the call. */
interface Typed {
  readonly secrets: Map<string, string>;
  readonly answers: Map<string, string>;
  readonly replace: ReadonlySet<string>;
}

function typedRows(rows: readonly SecretRow[], body: InputDeliverBody): Typed {
  if (body.padded !== undefined || body.entry !== undefined || body.sealed === true || body.save !== undefined)
    throw new InputRequestError('bad_request', 'this request takes only values typed into its rows');
  const secrets = new Map<string, string>();
  const answers = new Map<string, string>();
  for (const each of body.fields ?? []) {
    const row = rows.find(candidate => candidate.id === each.field);
    if (row === undefined) throw new InputRequestError('bad_request', 'that row is not on this request');
    const value = unpadInputValue(each.padded);
    if (value === undefined) throw new InputRequestError('bad_request', 'the value was not sent in the expected form');
    if (isSecretRow(row)) {
      secrets.set(row.id, value);
      continue;
    }
    const problem = inputValueProblem(value, 'plain');
    if (problem !== undefined) throw new InputRequestError('bad_request', problem);
    if (row.kind === 'yesno' && value !== 'Yes' && value !== 'No')
      throw new InputRequestError('bad_request', 'a yes or no row takes Yes or No');
    if (row.kind === 'one' && !row.options.includes(value))
      throw new InputRequestError('bad_request', 'a pick-one row takes one of its options');
    answers.set(row.id, value);
  }
  const replace = new Set(body.replace ?? []);
  for (const id of replace) {
    const row = rows.find(candidate => candidate.id === id);
    if (row === undefined || !isSecretRow(row)) throw new InputRequestError('bad_request', 'that row is not a secret');
  }
  return { secrets, answers, replace };
}

/** A secret value one row can take: the plain length rules, and one line (a pasted file is refused for its row only). */
function rowProblem(value: string): string | undefined {
  if (/[\r\n]/u.test(value)) return ONE_VALUE_SENTENCE;
  return inputValueProblem(value, 'secret') === undefined ? undefined : TOO_SHORT_OR_LONG;
}

const SETTLED: ReadonlySet<SecretRowResult['status']> = new Set(['saved', 'replaced', 'not_given']);
const WRITTEN: ReadonlySet<SecretRowResult['status']> = new Set(['saved', 'replaced']);

/** The target a restart gives a card of rows it can no longer rebuild: the rows are gone with the daemon's memory, so it only ends. */
const RESTORED_SET_TARGET: Extract<InputTarget, { readonly kind: 'secrets' }> = {
  kind: 'secrets',
  key: 'set',
  rows: [{ id: 's1', kind: 'secret', name: 'restored', why: 'restored after a restart' }],
};

/** The target a request journalled from an event carries: a card of rows cannot be rebuilt, anything else is its kind and key. */
export const restoredTarget = (target: { readonly kind: InputTarget['kind']; readonly key: string }): InputTarget =>
  target.kind === 'secrets' ? RESTORED_SET_TARGET : ({ kind: target.kind, key: target.key } as InputTarget);

/** The flag of a card of rows. */
export const SET_RISK = { level: 'green', reason: 'Goes straight to the Vault; the ferret is not shown it.' } as const;

/** The plain answers of a finished card, kept in RAM only until the ferret has been told (never in a record). */
const answersOf = new Map<string, readonly { readonly label: string; readonly text: string }[]>();

/**
 * THE OWNER'S PRESS. Owner only (the caller checked). The digest of what the card showed must still be what the store
 * holds: any difference redraws the card and writes NOTHING. Then each secret row is written alone, in order, by the same
 * one-turn check-and-write a secure paste uses with the `exists` the owner SAW; a row that exists is written only when the
 * owner ticked "Replace it". The result of every row is recorded as it happens. A request ends `delivered` only when
 * every secret row is settled: written, or left empty by a press that carries `finish` (that press ends the card, and its empty rows read
 * `not_given`). Any other press leaves the card pending while a secret row is empty and not saved, and says which rows are not written.
 */
export async function deliverSet(
  host: SetHost,
  held: Held,
  body: InputDeliverBody,
  by: InputActor,
): Promise<InputDeliverResult> {
  const request = held.request;
  const target = request.target;
  if (target.kind !== 'secrets') throw new InputRequestError('bad_request', 'this is not a request of secrets');
  const rows = target.rows;
  const typed = typedRows(rows, body);
  const looked = await observeSet(host.deps.target, request.sessionId, rows);
  if (!looked.ok) throw new InputRequestError('unavailable', looked.sentence);
  const nowDigest = digestFacts(looked.facts);
  if (body.observedDigest !== request.observedDigest || nowDigest !== request.observedDigest) {
    // The card is older than the store: redraw it with what is true now, empty, and write nothing.
    held.request = { ...request, observed: looked.facts, observedDigest: nowDigest };
    throw new InputRequestError(
      'conflict',
      'what this request showed is no longer what the store holds; it was redrawn, nothing was saved. Check it and press Save again',
      INPUT_ERROR_CODES.targetRebound,
    );
  }
  const before = request.results ?? [];
  const settled = new Map(before.filter(result => WRITTEN.has(result.status)).map(result => [result.id, result]));
  const given = [...typed.secrets.keys()].filter(id => !settled.has(id));
  const finish = body.finish === true;
  if (!finish && given.length === 0 && settled.size === 0 && typed.answers.size === 0)
    throw new InputRequestError('bad_request', 'type at least one value, or dismiss the request');
  held.request = { ...request, state: 'delivering' };
  try {
    await host.journal(held.request, 'delivering', undefined, undefined, body.deliveryId);
  } catch {
    held.request = request;
    throw new InputRequestError('unavailable', 'Ferretry could not record the attempt, so nothing was saved');
  }
  const results: SecretRowResult[] = [];
  /** Every row's word so far: the ones written before this press, then this press's own. */
  /** Rows this finishing press left empty: they read `not given` only if the card really ends, so a refusal elsewhere leaves them unsaid. */
  const endedEmpty = new Set<string>();
  const snapshot = (): SecretRowResult[] => [...settled.values(), ...results.filter(result => !settled.has(result.id))];
  try {
    for (const row of rows.filter(isSecretRow)) {
      const done = settled.get(row.id);
      if (done !== undefined) {
        results.push(done);
        continue;
      }
      const value = typed.secrets.get(row.id);
      const saw = looked.facts.rows.find(fact => fact.id === row.id);
      if (value === undefined || saw === undefined) {
        // An empty row is `not given` only by the press that ENDS the card; any other press leaves it open and unsaid.
        if (finish || saw === undefined) {
          results.push({ id: row.id, status: 'not_given' });
          if (finish && saw !== undefined) endedEmpty.add(row.id);
        } else {
          // A row the daemon refused and the owner has not typed again keeps its word, so the card still says it was not saved.
          const refused = before.find(result => result.id === row.id && result.status === 'refused');
          if (refused !== undefined) results.push(refused);
        }
        continue;
      }
      const problem = rowProblem(value);
      if (problem !== undefined) {
        results.push({ id: row.id, status: 'refused', sentence: problem });
        continue;
      }
      if (saw.exists && !typed.replace.has(row.id)) {
        results.push({ id: row.id, status: 'refused', sentence: NOT_TICKED_SENTENCE });
        continue;
      }
      // Held in the redaction window BEFORE it is written, so a read racing the write already hides it.
      host.deps.values.hold(request.sessionId, value, request.agendaItemId);
      const values: InputFieldValue[] = [{ field: row.id, text: value }];
      let wrote: Awaited<ReturnType<InputTargetPort['type']>>;
      try {
        wrote = await host.deps.target.type(request.sessionId, placeOf(row), values, false, {
          kind: 'secret',
          name: saw.name,
          exists: saw.exists,
          ...(saw.scope === undefined ? {} : { scope: saw.scope }),
          ...(saw.scopeId === undefined ? {} : { scopeId: saw.scopeId }),
        });
      } catch {
        wrote = 'uncertain';
      }
      results.push(resultOf(row.id, saw.exists, wrote));
      if (wrote === 'uncertain') unsureOf.set(request.id, new Set([...(unsureOf.get(request.id) ?? []), row.id]));
      // A change to the secret store is KEPT like `fy secret set`: the name, the scope and whether it replaced one; never a value.
      if (wrote === 'typed' || wrote === 'uncertain')
        await host.deps.audit
          .stored({
            sessionId: request.sessionId,
            requestId: request.id,
            actor: by,
            name: saw.name,
            replaced: saw.exists,
            ...(saw.scope === undefined || saw.scopeId === undefined ? {} : { scope: saw.scope, scopeId: saw.scopeId }),
            ...(wrote === 'uncertain' ? { uncertain: true as const } : {}),
          })
          .catch(() => undefined);
      // Each row's result is durable before the next row is written: a stop in the middle loses no row's word.
      held.request = { ...held.request, results: snapshot() };
      await host.journal(held.request, 'delivering', undefined, undefined, body.deliveryId).catch(() => undefined);
    }
  } catch (error) {
    // Something unexpected stopped the press: the card is open again with the words of the rows that were written.
    held.request = { ...held.request, state: 'pending', results: snapshot(), ...knownAfter(looked.facts, snapshot()) };
    throw error;
  }
  const secretRows = rows.filter(isSecretRow);
  const every = secretRows.flatMap(row => results.find(result => result.id === row.id) ?? []);
  const complete = every.length === secretRows.length && every.every(result => SETTLED.has(result.status));
  const all = complete ? every : every.filter(result => !endedEmpty.has(result.id));
  const answers = rows.flatMap(row => {
    const text = isSecretRow(row) ? undefined : typed.answers.get(row.id);
    return text === undefined || isSecretRow(row) ? [] : [{ label: row.label, text }];
  });
  if (!complete) {
    // Half done: the card stays open, saved rows stay locked, the ferret is told nothing yet.
    held.request = { ...held.request, state: 'pending', results: all, ...knownAfter(looked.facts, all) };
    await host.journal(held.request, 'requested').catch(() => undefined);
    return { id: request.id, deliveryId: body.deliveryId, state: 'pending', submitted: false, results: all };
  }
  held.request = { ...held.request, results: all };
  answersOf.set(request.id, answers);
  // What `input_wait` says to the ferret from now on is set BEFORE the waiters are woken, so none reads a bare "answered".
  held.saved = capped(setTellOf(held.request, 'delivered', undefined));
  try {
    await host.finish(held, 'delivered', undefined, by, { closeCard: true, tellAgent: true });
  } finally {
    answersOf.delete(request.id);
    unsureOf.delete(request.id);
  }
  return {
    id: request.id,
    deliveryId: body.deliveryId,
    state: held.request.state,
    submitted: false,
    results: all,
  };
}

/** What `input_wait` carries: long answers are cut and the end says where the rest is (the message to the ferret holds it whole). */
const capped = (text: string): string =>
  text.length <= 1200 ? text : `${clipAtWord(text, 1170)} … the rest is in the message.`;

/**
 * What the card knows after a press: the rows IT wrote now exist, so the next press compares against that. Any OTHER
 * change of the store (a name somebody else wrote or removed) still differs from this and is still refused.
 */
function knownAfter(
  facts: Extract<InputTargetFacts, { readonly kind: 'secrets' }>,
  results: readonly SecretRowResult[],
): { readonly observed: InputTargetFacts; readonly observedDigest: string } {
  const written = new Set(results.filter(result => WRITTEN.has(result.status)).map(result => result.id));
  const observed = { ...facts, rows: facts.rows.map(row => (written.has(row.id) ? { ...row, exists: true } : row)) };
  return { observed, observedDigest: digestFacts(observed) };
}

/** Rows whose write was cut off, by request id, in RAM: a row left empty afterwards reads "may be saved", not "not given". */
const unsureOf = new Map<string, Set<string>>();

function resultOf(
  id: string,
  existed: boolean,
  wrote: 'typed' | 'target_gone' | 'target_changed' | 'uncertain' | 'guard_refused' | 'reader_changed',
): SecretRowResult {
  if (wrote === 'typed') return { id, status: existed ? 'replaced' : 'saved' };
  const sentence =
    wrote === 'target_changed'
      ? CHANGED_SENTENCE
      : wrote === 'uncertain'
        ? UNCERTAIN_SENTENCE
        : wrote === 'target_gone'
          ? GONE_SENTENCE
          : GUARD_SENTENCE;
  return { id, status: 'refused', sentence };
}

/** The secret rows of the card with a name and its scope in the owner's words for a sentence to the ferret. */
function rowWords(row: SecretRowOf): string {
  return `${row.name}${row.scope === undefined ? '' : ` (${row.scope})`}`;
}

/**
 * WHAT THE FERRET IS TOLD when a card of rows ends, in plain words and no value: which names were saved (and how to use
 * them), which were not given or not saved, then the ordinary answers, which are plain and the ferret's to read.
 */
export function setTellOf(request: InputRequest, state: string, reason: InputReason | undefined): string {
  const target = request.target;
  const id = request.agendaItemId;
  const rows = target.kind === 'secrets' ? target.rows : [];
  const results = request.results ?? [];
  const line = (status: SecretRowResult['status']): string[] =>
    rows
      .filter(isSecretRow)
      .filter(row => results.find(result => result.id === row.id)?.status === status)
      .map(rowWords);
  const saved = [...line('saved'), ...line('replaced')];
  const usable = rows.filter(isSecretRow).filter(row => saved.includes(rowWords(row)));
  const uses =
    usable.length === 0
      ? ''
      : ` Use ${usable.map(row => `\${secret:${row.name}}`).join(', ')}; you can never read them.`;
  const listed = (label: string, names: string[]): string =>
    names.length === 0 ? '' : ` ${label}: ${names.join(', ')}.`;
  if (reason === 'interrupted' || reason === 'outcome_unknown')
    return `${id} was cut short when the daemon restarted. Some of its rows may already be saved: ask the owner to check Settings before you ask again.`;
  if (state !== 'delivered') {
    const kept = listed('Saved before it ended', saved);
    return `${id} ended without being answered whole (${state}${reason === undefined ? '' : `: ${reason.replaceAll('_', ' ')}`}).${kept} The rest was not saved. If you still need them, ask the owner.`;
  }
  const answers = answersOf.get(request.id) ?? [];
  const said =
    answers.length === 0 ? '' : ` Answers: ${answers.map(each => `${each.label}: ${each.text}`).join('; ')}.`;
  const unsure = unsureOf.get(request.id) ?? new Set<string>();
  const maybe = rows.filter(isSecretRow).filter(row => unsure.has(row.id) && line('not_given').includes(rowWords(row)));
  const missing = line('not_given').filter(word => !maybe.some(row => rowWords(row) === word));
  const count = `${saved.length} saved, ${missing.length} not given${maybe.length === 0 ? '' : `, ${maybe.length} may be saved`}`;
  const may =
    maybe.length === 0
      ? ''
      : ` May be saved (the store stopped while writing): ${maybe.map(rowWords).join(', ')}; ask the owner to check Settings.`;
  return `${id} was answered (${count}).${said}${listed('Saved', saved)}${listed('Not given', missing)}${may}${uses}`;
}

/** The ferret's words on a row, with any value the owner may have typed elsewhere masked: used for what the owner is shown. */
export async function redactedTarget(
  redact: (text: string) => Promise<string>,
  target: InputTarget,
): Promise<InputTarget> {
  if (target.kind !== 'secrets') return target;
  const rows = await Promise.all(
    target.rows.map(async (row): Promise<SecretRow> => {
      if (row.kind === 'secret') return { ...row, why: clipAtWord(await redact(row.why), 120) || '…' };
      const label = clipAtWord(await redact(row.label), 60) || '…';
      return row.kind === 'one'
        ? {
            ...row,
            label,
            options: await Promise.all(row.options.map(async option => clipAtWord(await redact(option), 40) || '…')),
          }
        : { ...row, label };
    }),
  );
  return { ...target, rows };
}

/**
 * A card of rows after a restart: its rows lived only in the daemon's memory and its request record, so it cannot be drawn again.
 * A pending one ends as interrupted and a written-to one as outcome unknown, each told to the ferret with "some rows may be
 * saved"; a finished one comes back as its state, like any other.
 */
export async function reviveSetCard(
  host: SetHost,
  event: InputEvent,
  now: number,
  finalStates: ReadonlySet<InputRequest['state']>,
  keptMs: number,
): Promise<void> {
  if (host.held.has(event.requestId) || event.expiresAt === undefined) return;
  const final = finalStates.has(event.state);
  const writing = event.type === INPUT_JOURNAL_EVENT_TYPES.delivering;
  if (final ? Date.parse(event.expiresAt) <= now - keptMs : !writing && Date.parse(event.expiresAt) <= now) return;
  const prompt = await host.deps.agenda.promptOf(event.sessionId, event.agendaItemId);
  if (prompt === undefined && !final && !writing) return;
  const request: InputRequest = {
    id: event.requestId,
    sessionId: event.sessionId,
    agendaItemId: event.agendaItemId,
    target: RESTORED_SET_TARGET,
    prompt: prompt ?? 'input request',
    sensitivity: 'secret',
    fields: [{ id: 's1', label: 'secret', sensitivity: 'secret' }],
    submit: event.submit ?? 'offer-owner',
    raisedAt: event.at,
    expiresAt: event.expiresAt,
    state: final ? event.state : 'pending',
  };
  const held: Held = {
    request,
    names: [request.target.key],
    checkFailures: 0,
    rebinds: 0,
    deliveries: new Map(),
    waiters: new Set(),
    upgraded: new Set(),
    ...(final && event.reason === 'outcome_unknown' ? { reason: event.reason } : {}),
  };
  host.held.set(request.id, held);
  if (final) return;
  await host.finish(held, 'cancelled', writing ? 'outcome_unknown' : 'interrupted', undefined, {
    closeCard: true,
    tellAgent: true,
    uncertain: writing,
  });
}
