/**
 * THE WAY PAST A NO (docs/bypass.md). When Ferretry refuses a ferret's call, the refusal carries one ready line. The ferret sends it with one
 * sentence, the owner gets ONE Request, and Allow runs THAT call: the same address, the same words, once, as the person who pressed.
 *
 * - WHO IT RUNS AS: the call is dispatched again with the presser's own session, so the grants, the unlock and the passkey of their device are
 *   asked exactly as when they press the button of that act in the app. The ferret gains nothing that lasts.
 * - WHAT RUNS is the call that was refused, held here; a ferret can not change it after the card stands. Another call is another card.
 * - ONLY IN MEMORY: a call can hold a value, so no file, no log and no card ever has it as it was. After a restart its card is taken away and
 *   the ferret is told to ask anew.
 * - WHAT A FERRET IS TOLD of the answer: that it is done, and the answer itself only for a read or a piece of ordinary work, never when it
 *   holds something like a credential.
 */
import { BYPASS_KEY_PREFIX, PRINTED_LETTER } from '../../contract/bypass.ts';
import type { AgentControlReader } from '../../contract/bound.ts';
import { ApiError, type ApiRequest, type ApiResponse, finalised, type PlainApiResponse } from '../../contract/http.ts';
import type { FerretId } from '../../contract/ids.ts';
import { REQUEST_ID_HEADER } from '../../contract/once.ts';
import type { Log } from '../../contract/ports.ts';
import type { PersonWouldPass } from '../../contract/route.ts';
import { currentRequest } from '../call-scope.ts';
import type { ApplyingBypass, BypassQuestion, HeldRequestAsks } from '../config/held-requests.ts';
import { publishResponse } from '../responses.ts';
import { type DoorKind, doorOf } from './doors.ts';
import { actOf, answerTold, askLine, callText, insteadOf, type NameOf, thingsOf, whyText } from './words.ts';

/** The most of a call that is kept for a yes. */
export const BODY_MAX = 256 * 1024;
/** How many refused calls of one ferret, and of all of them, are kept while nobody asks for them. */
export const PER_FERRET = 20;
const IN_ALL = 200;
/** How long the press waits for the act; a longer one goes on by itself and the ferret is told at its end. */
export const PRESS_WAIT_MS = 15_000;
/** How often a card is looked at: the owner put it away, or its ferret is gone. */
export const LOOK_MS = 30_000;
/** A question that no yes can answer any more goes this soon after the press that showed it: the press itself has to end first. */
export const GONE_MS = 2_000;

/** The button that runs it. */
const YES = 'Allow';
const NO = 'No';
/** The words of a yes and of a no on every card: one that stands from before a restart is read by them alone. */
const YES_WORDS: ReadonlySet<string> = new Set([YES, 'Start']);
const NO_WORDS: ReadonlySet<string> = new Set([NO, 'Not now']);
/** The title says the whole act: the chat keeps it as the line of what was allowed. Only a name nobody could read makes it longer. */
const TITLE_MAX = 120;
/** The parts of the card that are drawn as written, whole. */
const WHY_TAB = 'Its reason';
const CALL_TAB = 'What Allow runs';
/** The same on a card of the door's own: there it only tells more, so the page keeps it folded. */
const SENT_TAB = 'More: the call it sent';
/** Where the names of projects stand (a door every ferret may read). */
const PROJECTS = '/v1/projects';

/** One question of the owner for one call: a ferret that made an item beside its Request asked them twice. */
const ASKED_ONCE =
  'It stands on their agenda: make no item of yours for it, and go on with other work. You are told what came of it.';
/** Cut at a word where there is one near the end. */
const cut = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most - 1).replace(/(?<=.{12})\s\S*$/u, '')}…`;
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const FILE_CODES: ReadonlySet<string> = new Set([
  // What stands in such a file is a value, and a value is never given as text.
  'holds_secret',
  'project_file_private',
  'project_folder_private',
  'private_folder',
  'pairing_screen',
]);
/** A helper at a door that is open to leads alone: its lead does it, the owner is not asked. */
export const ASK_LEAD_CODE = 'ask_lead';
/** The codes of a press that was refused for what the presser may do (`grantRefusalCode` of the gate). */
const RIGHT_MISSING = /^grants?_/u;
/** A no that a person would hear too, or that asks for the ferret's own credential: a card would change nothing. */
const SAME_FOR_ALL: ReadonlySet<string> = new Set([
  ASK_LEAD_CODE,
  'grant_step_up_required',
  'worker_only',
  'worker_not_admitted',
  'member_only',
  'webrtc_device_only',
  'not_a_ferret',
  'ferret_only',
]);
/** The ferret's own prompt: its lead may be let past, the ferret itself waits for the answer. */
export const OWN_PROMPT: ReadonlySet<string> = new Set([
  'POST /v1/ferrets/:ferretId/answer',
  'POST /v1/ferrets/:ferretId/permission',
  'POST /v1/ferrets/:ferretId/dialog',
]);
/** What of the ferret's headers belongs to the act; everything else is the presser's. */
const ACT_HEADERS: readonly string[] = ['content-type', 'accept', 'if-match', 'x-fy-agenda-channel'];
const NOT_THE_PRESSERS: ReadonlySet<string> = new Set([
  ...ACT_HEADERS,
  'content-length',
  'if-none-match',
  'range',
  REQUEST_ID_HEADER,
]);

/** A refused call as the dispatcher hands it over. */
interface RefusedCall {
  readonly request: ApiRequest;
  /** The door's declared key, `POST /v1/…`. */
  readonly key: string;
  /** The title of the plugin that owns it. */
  readonly owner: string;
  /** Said by a door that answers `{refused}` with a 200: a person's own call would go through. */
  readonly yes?: PersonWouldPass;
}

interface Kept {
  readonly code: string;
  readonly ferret: FerretId;
  readonly key: string;
  readonly owner: string;
  readonly kind: DoorKind | undefined;
  readonly words?: string;
  /** Its no was a plain answer: what the door said a person's yes would run, in place of the call as it was refused. */
  readonly yes?: PersonWouldPass;
  readonly method: string;
  readonly path: string;
  readonly query: ApiRequest['query'];
  readonly headers: ApiRequest['headers'];
  readonly body: string;
  /** What it is, in words, once it was asked for: "to archive the project garden". */
  act?: string;
  /** The Request it was raised as. */
  item?: string;
  /** How often it was sent: each try is its own request. */
  tries: number;
  running?: Promise<Outcome>;
  /** The press did not wait for its end: the card is answered, whatever comes of it. */
  left?: true;
  /** Why no yes can do it any more: its question is taken away with these words at the next look. */
  gone?: string;
}

type Call = Omit<Kept, 'code' | 'tries' | 'act' | 'item' | 'running' | 'left' | 'gone'>;

type Outcome =
  | {
      readonly kind: 'done';
      readonly says?: string;
      /** One line for the person who pressed: what came of it. The ferret is told `says`. */
      readonly did?: string;
      readonly answer?: string;
      readonly printed?: true;
    }
  | { readonly kind: 'passkey'; readonly error: ApiError }
  | {
      readonly kind: 'no';
      readonly says: string;
      /** The one who pressed may not do this: nobody allowed anything, and the question stands as before. */
      readonly notTheirs?: true;
      /** No later yes can do it either. */
      readonly gone?: true;
    };

export interface BypassSources {
  asks(): HeldRequestAsks | undefined;
  ferrets(): Pick<AgentControlReader, 'callsignOf' | 'standingOf' | 'leadOf'> | undefined;
  /** Sends a call through the one table every call goes through; `yes` runs in place of the door's handler, behind the question it names. */
  dispatch(request: ApiRequest, yes?: PersonWouldPass): Promise<ApiResponse>;
  readonly binary: string;
  random(): string;
  after(ms: number, fn: () => void): () => void;
  readonly log: Log;
}

export interface Bypass {
  /** The refusal as the ferret gets it: with the ready line, or with what to do instead. Any other answer goes as it is. */
  offer(call: RefusedCall, ferret: FerretId, response: ApiResponse): Promise<ApiResponse>;
  /** The ferret asks. Answers the sentence it is told. */
  ask(
    input: { readonly code?: string | undefined; readonly why: string },
    ferret: FerretId,
    /** The ferret's own call: names on the card are read with what the ferret itself may read. */
    call: ApiRequest,
  ): Promise<string>;
  start(): () => void;
}

const bodyOf = (response: ApiResponse): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(finalised(response).body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function bypass(sources: BypassSources): Bypass {
  /** In the order they were refused: the last one is the newest. */
  const kept = new Map<string, Kept>();
  let running = false;
  let cancelLook: (() => void) | undefined;

  const callsign = (ferret: FerretId): string => {
    const name = sources.ferrets()?.callsignOf?.(ferret);
    return name === undefined ? 'a ferret' : `:${name}`;
  };

  /** The act without its first word, as it stands inside a sentence of ours. */
  const actWordsOf = (row: Kept): string =>
    (row.act ?? actOf(row.key, row.path)).replace(/^(?:to|for) /u, '').replaceAll(/[“”]/gu, '');

  /** What the things in the address are called: a ferret by its callsign, a project by its name. */
  const names = async (row: Kept, call: ApiRequest): Promise<NameOf> => {
    const known = new Map<string, string>();
    for (const { collection, id } of thingsOf(row.key, row.path)) {
      if (collection === 'ferrets') {
        const name = sources.ferrets()?.callsignOf?.(id as FerretId);
        if (name !== undefined) known.set(`${collection}/${id}`, `:${name}`);
      }
      if (collection === 'projects') {
        const name = await projectName(id, call);
        if (name !== undefined) known.set(`${collection}/${id}`, name);
      }
    }
    return (collection, id) => known.get(`${collection}/${id}`);
  };
  const projectName = async (id: string, call: ApiRequest): Promise<string | undefined> => {
    try {
      const listed = finalised(
        await sources.dispatch({
          ...call,
          method: 'GET',
          path: PROJECTS,
          query: new Map(),
          text: () => Promise.resolve(''),
        }),
      );
      const projects = JSON.parse(listed.body) as readonly { id?: unknown; name?: unknown }[];
      const name = projects.find(each => each.id === id)?.name;
      return typeof name === 'string'
        ? cut(name.replaceAll(/[^\p{L}\p{N}._+@-]+/gu, ' ').trim(), 40) || undefined
        : undefined;
    } catch {
      return undefined;
    }
  };

  const tell = async (ferret: FerretId, text: string, sendId: string): Promise<void> => {
    const stands = sources.ferrets()?.standingOf?.(ferret);
    // One that has ended is not started again by the word of an old wish.
    if (stands === 'ended' || stands === 'gone') return;
    try {
      await sources.asks()?.tell?.(ferret, `[ferretry] ${text}`, `kernel.bypass:${sendId}`);
    } catch {
      sources.log.warn('a ferret could not be told what came of the call it asked for');
    }
  };

  const sameCall = (one: Kept, call: Call): boolean =>
    one.ferret === call.ferret &&
    one.method === call.method &&
    one.path === call.path &&
    one.body === call.body &&
    JSON.stringify([...one.query]) === JSON.stringify([...call.query]) &&
    ACT_HEADERS.every(name => one.headers.get(name) === call.headers.get(name));
  /**
   * The same call, and a yes to it would still be to the same thing: a merge holds a commit, and the next one is another act. One whose thing is gone
   * only waits for its question to close: the same call is asked anew.
   */
  const same = (one: Kept, call: Call): boolean =>
    one.gone === undefined &&
    sameCall(one, call) &&
    one.yes?.act === call.yes?.act &&
    one.yes?.words === call.yes?.words;

  /** Keeps a refused call, or finds the one that already stands for it. The oldest that nobody asked for makes room. */
  const keep = (call: Call): Kept => {
    const known = [...kept.values()].find(each => same(each, call));
    if (known !== undefined) {
      kept.delete(known.code);
      kept.set(known.code, known);
      return known;
    }
    const waiting = (own: boolean): readonly Kept[] =>
      [...kept.values()].filter(each => each.item === undefined && (!own || each.ferret === call.ferret));
    for (const [own, most] of [
      [true, PER_FERRET],
      [false, IN_ALL],
    ] as const)
      for (const old of waiting(own).slice(0, Math.max(0, waiting(own).length - most + 1))) kept.delete(old.code);
    const code = sources.random().replaceAll('-', '').slice(0, 6).toLowerCase();
    const row: Kept = { ...call, code, tries: 0 };
    kept.set(code, row);
    return row;
  };

  const offer: Bypass['offer'] = async (call, ferret, response) => {
    const { yes } = call;
    if (response.status !== 403 && (yes === undefined || response.status !== 200)) return response;
    const refused = bodyOf(response);
    const field = response.status === 403 ? 'error' : 'refused';
    const code = typeof refused.code === 'string' ? refused.code : '';
    if (typeof refused[field] !== 'string' || FILE_CODES.has(code) || SAME_FOR_ALL.has(code)) return response;
    const door = doorOf(call.key);
    const own = OWN_PROMPT.has(call.key) && call.request.path.split('/')[3] === ferret;
    const kind = own ? 'answer' : door?.kind;
    let line: string;
    let extra: Readonly<Record<string, unknown>> = {};
    if (kind !== undefined && kind !== 'work' && kind !== 'asked') line = insteadOf(kind, sources.binary);
    else {
      let body: string;
      try {
        body = call.request.method === 'GET' ? '' : await call.request.text(BODY_MAX);
      } catch {
        return response;
      }
      const { method, path, query, headers } = call.request;
      const row = keep({
        ferret,
        key: call.key,
        owner: call.owner,
        kind: yes === undefined ? kind : 'work',
        ...(door?.words === undefined ? {} : { words: door.words }),
        ...(yes === undefined ? {} : { yes }),
        ...(yes?.words === undefined ? {} : { words: yes.words }),
        method,
        path,
        query,
        headers: new Map(
          ACT_HEADERS.flatMap(name => (headers.has(name) ? [[name, headers.get(name) as string] as const] : [])),
        ),
        body,
      });
      line = askLine(sources.binary, row.code);
      // An answer has a shape of its own that its client checks: the line stands in its sentence alone.
      if (yes === undefined || response.status === 403) extra = { bypass: row.code };
    }
    const said = (from: ApiResponse): PlainApiResponse => {
      const { [field]: sentence, ...rest } = bodyOf(from);
      const whole = String(sentence).trimEnd();
      // The refusal gives way, never the line: one letter too many and the client of the door reads nothing at all.
      const text = yes === undefined ? whole : cut(whole, yes.longest - line.length - 2);
      return {
        status: from.status,
        headers: from.headers,
        body: JSON.stringify({ ...rest, ...extra, [field]: `${text}${/[.!?…]$/u.test(text) ? '' : '.'} ${line}` }),
      };
    };
    // The final check stays the door's own: when it says something else at the end, that is what goes.
    const last = (): ReturnType<NonNullable<ApiResponse['late']>> => {
      const now = finalised(response);
      return now.status === response.status ? publishResponse(said(now)) : (now as PlainApiResponse);
    };
    return response.late === undefined ? said(response) : { ...last(), late: last };
  };

  /** The call as the person who pressed sends it. */
  const asPresser = (row: Kept, presser: ApiRequest): ApiRequest => {
    const { onRoute: _route, signal: _signal, ...own } = presser;
    return {
      ...own,
      method: row.method,
      path: row.path,
      query: row.query,
      headers: new Map([
        ...[...presser.headers].filter(([name]) => !NOT_THE_PRESSERS.has(name)),
        ...row.headers,
        [REQUEST_ID_HEADER, `bypass-${row.item ?? row.code}-${String(row.tries)}`],
      ]),
      text: () => Promise.resolve(row.body),
    };
  };

  const run = async (row: Kept, presser: ApiRequest): Promise<Outcome> => {
    row.tries += 1;
    let response: ApiResponse;
    try {
      response = finalised(await sources.dispatch(asPresser(row, presser), row.yes));
    } catch {
      return { kind: 'no', says: 'the call failed' };
    }
    const said = bodyOf(response);
    if (response.status < 400) {
      if (row.yes !== undefined && typeof said.refused === 'string')
        return { kind: 'no', says: said.refused, ...(said.gone === true ? { gone: true } : {}) };
      if (row.yes !== undefined && typeof said.told === 'string')
        return { kind: 'done', says: said.told, ...(typeof said.did === 'string' ? { did: said.did } : {}) };
      return { kind: 'done', ...(row.method === 'GET' || row.kind === 'work' ? answerTold(response.body) : {}) };
    }
    const { error, code, ...rest } = said;
    const says = typeof error === 'string' ? error : `the call was answered with ${String(response.status)}`;
    // What the app itself answers with a passkey: it asks, and sends the same press again.
    if (code === 'grant_step_up_required' || code === 'unlock_required')
      return { kind: 'passkey', error: new ApiError(response.status, says, code, undefined, rest) };
    return { kind: 'no', says, ...(typeof code === 'string' && RIGHT_MISSING.test(code) ? { notTheirs: true } : {}) };
  };

  const over = (row: Kept): void => void kept.delete(row.code);

  /** What the owner did, as the ferret is told it. */
  const words = (answer: ApplyingBypass['answer']): string => {
    const text = answer.text?.trim() ?? '';
    return text === '' ? '' : ` Their words: “${text.replaceAll(/\s+/gu, ' ')}”`;
  };

  /** Runs once the act is at its end, whether somebody still waits for it or not. */
  const settle = async (row: Kept, outcome: Outcome, answer: ApplyingBypass['answer']): Promise<void> => {
    // The press that still waits gets the passkey's question itself. One that did not wait is over: its ferret hears why nothing was done.
    if (outcome.kind === 'passkey' && row.left !== true) return;
    // A press without the right is no answer: the one who pressed reads why, and the ferret waits on. One that did not wait read nothing and closed the question.
    if (outcome.kind === 'no' && outcome.notTheirs === true && row.left !== true) return;
    const says =
      outcome.kind === 'no' ? outcome.says : 'it needed the passkey of the owner. Run the command again and ask anew';
    const act = `“${actWordsOf(row)}”`;
    if (outcome.kind === 'done') {
      over(row);
      // The first paragraph is what the chat shows; the answer stands after a blank line, which the chat keeps behind its "Show" control.
      const first = `The owner allowed ${act}. ${outcome.says ?? 'It is done.'}${words(answer)}`;
      await tell(
        row.ferret,
        outcome.answer === undefined ? first : `${first}\n\n${outcome.answer}`,
        `${String(row.item)}:done${outcome.printed === true ? PRINTED_LETTER : ''}`,
      );
      return;
    }
    if (row.left === true) over(row);
    else if (outcome.kind === 'no' && outcome.gone === true) {
      row.gone = outcome.says;
      look(GONE_MS);
    }
    await tell(
      row.ferret,
      `The owner allowed ${act}, but it did not go through: ${says.replace(/[.!?]$/u, '')}.${words(answer)}`,
      `${String(row.item)}:failed:${String(row.tries)}`,
    );
  };

  const apply = async (
    given: ApplyingBypass,
  ): Promise<'applied' | { readonly did: string } | { readonly refused: string }> => {
    // The kernel's other Requests are decided at their own place.
    if (given.raiseKey?.startsWith(BYPASS_KEY_PREFIX) !== true) return 'applied';
    const row = [...kept.values()].find(each => each.item === given.ask);
    const { answer } = given;
    if (answer.effect !== 'choose' || !YES_WORDS.has(answer.choice ?? '')) {
      if (row !== undefined) {
        over(row);
        // Their own words are no "no": the ferret does what they say, and may ask again.
        const no = answer.effect === 'reject' || (answer.effect === 'choose' && NO_WORDS.has(answer.choice ?? ''));
        await tell(
          row.ferret,
          no
            ? `The owner said no to “${actWordsOf(row)}”.${words(answer)}`
            : `The owner answered your request for “${actWordsOf(row)}” ${words(answer) === '' ? 'without a yes' : 'in their own words'}, so nothing was run yet.${words(answer)} Do what they say. If you still need it, run the command again and ask anew.`,
          `${given.ask}:no`,
        );
      }
      return 'applied';
    }
    if (row === undefined)
      return { refused: 'Ferretry started again since this was asked, so the call is gone. The ferret asks anew.' };
    const presser = currentRequest();
    if (presser === undefined) return { refused: 'Press Allow in the app.' };
    // Two presses are one act: the second waits for the first.
    if (row.running === undefined) {
      const act = (async () => {
        const outcome = await run(row, presser);
        delete row.running;
        await settle(row, outcome, answer);
        return outcome;
      })();
      row.running = act;
    }
    let cancel = (): void => undefined;
    const outcome = await Promise.race([
      row.running,
      new Promise<'long'>(resolve => {
        cancel = sources.after(PRESS_WAIT_MS, () => resolve('long'));
      }),
    ]);
    cancel();
    if (outcome === 'long') row.left = true;
    if (outcome === 'long') return 'applied';
    if (outcome.kind === 'done') return outcome.did === undefined ? 'applied' : { did: outcome.did };
    if (outcome.kind === 'passkey') throw outcome.error;
    return { refused: `Not done: ${outcome.says}` };
  };

  const questionOf = (row: Kept, act: string, reason: string): BypassQuestion => {
    const card = row.yes?.card;
    if (card !== undefined)
      return {
        kind: 'choice',
        title: cut(card.title, TITLE_MAX),
        why: card.why,
        tabs: [
          ...card.parts.map(({ name, body }) => ({ name, body })),
          { name: WHY_TAB, body: whyText(reason) },
          { name: SENT_TAB, body: callText(row) },
        ],
        options: [{ label: card.yes }, { label: card.no }],
        urgency: 2,
        about: { kind: 'ferret', ref: row.ferret },
        raisedBy: 'daemon',
      };
    const lead = sources.ferrets()?.leadOf?.(row.ferret);
    const name = sources.ferrets()?.callsignOf?.(row.ferret) ?? 'A ferret';
    const title = `${capital(name)} asks ${act.replaceAll(/(?<= ):(?=\S)/gu, '')}`;
    // The title says it already: it is said a second time only when it was cut, or when there is a lead to name.
    const again = title.length > TITLE_MAX || lead !== undefined;
    return {
      kind: 'choice',
      title: cut(title, TITLE_MAX),
      why: [
        ...(again
          ? [`${capital(name)}${lead === undefined ? '' : `, a helper of ${callsign(lead)},`} asks ${act}.`]
          : []),
        ...(row.words === undefined ? [] : [`**${row.words}**`]),
        'It may not do this by itself. Allow runs it once, as you.',
      ].join('\n\n'),
      tabs: [
        { name: WHY_TAB, body: whyText(reason) },
        { name: CALL_TAB, body: callText(row) },
      ],
      options: [{ label: YES }, { label: NO }],
      urgency: 2,
      about: { kind: 'ferret', ref: row.ferret },
      raisedBy: 'daemon',
    };
  };

  const ask: Bypass['ask'] = async (input, ferret, call) => {
    const own = [...kept.values()].filter(each => each.ferret === ferret);
    const row = input.code === undefined ? own.at(-1) : own.find(each => each.code === input.code);
    if (row === undefined)
      throw new ApiError(
        404,
        'There is no refused call under that code any more. Run the command again: its refusal carries a new one.',
        'not_found',
      );
    const asks = sources.asks();
    if (row.item !== undefined) {
      await asks?.askedAgain?.(row.item).catch(() => false);
      return `The owner is asked already. ${ASKED_ONCE}`;
    }
    if (asks?.raise === undefined)
      throw new ApiError(503, 'The owner cannot be asked right now. Try again in a moment.', 'unavailable');
    const act = row.yes?.act ?? actOf(row.key, row.path, await names(row, call));
    row.act = act;
    row.item = String(
      await asks.raise(questionOf(row, act, input.why), {
        requestId: `kernel.bypass:${row.ferret}:${row.code}`,
        raiseKey: `${BYPASS_KEY_PREFIX}${row.ferret}:${row.code}`,
      }),
    );
    for (const old of own)
      if (
        old !== row &&
        old.item !== undefined &&
        old.running === undefined &&
        (sameCall(old, row) || (row.yes?.card !== undefined && old.yes?.card?.kind === row.yes.card.kind))
      ) {
        // The older question is about what the call would have done then: a yes to it could only be refused. Of a kind with a card of its own
        // a ferret has one open question: the owner decides on the newest.
        over(old);
        await asks.close?.(old.item, { reason: 'withdrawn' }, { requestId: `kernel.bypass-moved:${old.item}` });
      }
    look();
    const lead = row.yes?.card === undefined ? undefined : sources.ferrets()?.leadOf?.(ferret);
    if (lead !== undefined && row.yes?.card !== undefined) await tell(lead, row.yes.card.leadHears, `${row.item}:lead`);
    return `The owner is asked ${act}. ${ASKED_ONCE}`;
  };

  /** The cards this daemon did not raise itself: it started again, so what they would run is gone. */
  const sweep = async (asks: HeldRequestAsks): Promise<void> => {
    let cursor: string | undefined;
    do {
      const page = await asks.find({
        keyPrefix: BYPASS_KEY_PREFIX,
        state: ['open'],
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const { id } of page.rows) {
        if ([...kept.values()].some(each => each.item === id)) continue;
        const ferret = (await asks.show(id))?.raiseKey?.split(':')[1] as FerretId | undefined;
        // One that is on its way back after a restart is told when it is there: its card waits for the next look.
        if (ferret !== undefined && sources.ferrets()?.standingOf?.(ferret) === 'away') continue;
        await asks.close?.(id, { reason: 'withdrawn' }, { requestId: `kernel.bypass-gone:${id}` });
        if (ferret !== undefined)
          await tell(
            ferret,
            'Ferretry started again, so the call you asked the owner for is gone. If you still need it, run the same command again now: that asks them anew, and they have nothing to remember.',
            `${id}:gone`,
          );
      }
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
  };

  /** A card the owner put away is a no; the card of a ferret that is gone goes, and one whose thing is gone. */
  const closed = async (asks: HeldRequestAsks): Promise<void> => {
    for (const row of [...kept.values()]) {
      if (row.item === undefined || row.running !== undefined) continue;
      const stands = sources.ferrets()?.standingOf?.(row.ferret);
      if (row.gone !== undefined || stands === 'gone' || (stands === 'ended' && row.yes?.card !== undefined)) {
        await asks.close?.(
          row.item,
          row.gone === undefined ? { reason: 'withdrawn' } : { reason: 'source-gone', note: row.gone },
          { requestId: `kernel.bypass-gone:${row.item}` },
        );
        // Only now: a close that failed is tried again at the next look.
        over(row);
      } else if ((await asks.show(row.item))?.closeReason !== undefined && kept.has(row.code)) {
        over(row);
        await tell(
          row.ferret,
          `The owner closed your request for “${actWordsOf(row)}” without a yes.`,
          `${row.item}:no`,
        );
      }
    }
  };

  let swept = false;
  let attached: HeldRequestAsks | undefined;
  const lookNow = async (): Promise<void> => {
    const asks = sources.asks();
    if (asks === undefined) return;
    if (attached !== asks) {
      asks.registerSource?.({ apply });
      attached = asks;
    }
    if (!swept) {
      await sweep(asks);
      swept = (await asks.find({ keyPrefix: BYPASS_KEY_PREFIX, state: ['open'], limit: 100 })).rows.every(({ id }) =>
        [...kept.values()].some(each => each.item === id),
      );
    }
    await closed(asks);
  };
  const look = (ms = LOOK_MS): void => {
    if (!running || (cancelLook !== undefined && ms === LOOK_MS)) return;
    cancelLook?.();
    cancelLook = sources.after(ms, () => {
      cancelLook = undefined;
      void again();
    });
  };
  const again = async (): Promise<void> => {
    try {
      await lookNow();
    } catch {
      sources.log.warn('the Requests for calls ferrets asked for could not be looked at; they are looked at again');
    }
    if (!swept || attached === undefined || [...kept.values()].some(each => each.item !== undefined)) look();
  };

  return {
    offer,
    ask,
    start: () => {
      running = true;
      void again();
      return () => {
        running = false;
        cancelLook?.();
      };
    },
  };
}
