/**
 * WHAT A PAGE THAT DOES NOT ASK FOR IT NEVER GETS. The engine and reply voice views gained optional fields (`runtime.detail`,
 * `failure.detail`, `choice.options[].measured`). Their schemas are strict, so a page opened BEFORE an update refuses an answer with
 * a field it does not know, and Talk then says the machine cannot be reached until the page is reloaded. A page that wants the new
 * fields says so (`?detail=1` on every request that answers with a view: read, install, cancel, remove); any other caller gets the
 * answer in exactly the shape it always had. A page that asks of a daemon that does not know the flag simply gets no new field.
 * `stopWords`, `waiting` and `tooSlow` came later than those and have flags of their own, because the pages in between already ask for `detail`.
 */
import type { CallContext } from '@ferretry/kernel/contract';
import type {
  ReplyVoiceView,
  SpokenLanguage,
  VoiceEngineView,
  VoiceFailure,
  VoiceRuntime,
} from '../../../contract/index.ts';
import {
  TinyLanguageSchema,
  VOICE_DETAIL_QUERY,
  VOICE_LANGUAGE_QUERY,
  VOICE_PACE_QUERY,
  VOICE_STOP_WORDS_QUERY,
  VOICE_TINY_QUERY,
  VOICE_WAITING_QUERY,
} from '../../../contract/index.ts';

/** Whether the caller asked for the fields an older page does not know. */
const asksFor = (call: CallContext, field: string): boolean => call.request.query.get(field)?.[0] === '1';
const wantsDetail = (call: CallContext): boolean => asksFor(call, VOICE_DETAIL_QUERY);

const plainRuntime = ({ detail: _detail, ...rest }: VoiceRuntime): Omit<VoiceRuntime, 'detail'> => rest;
const plainFailure = ({ detail: _detail, ...rest }: VoiceFailure): Omit<VoiceFailure, 'detail'> => rest;

/** What the page says its person speaks (`?language=de`); any word that is not one of TinyASR's languages is `other`, and none at all is an older page. */
export function languageOf(call: CallContext): SpokenLanguage {
  const said = call.request?.query?.get(VOICE_LANGUAGE_QUERY)?.[0];
  if (said === undefined) return undefined;
  const read = TinyLanguageSchema.safeParse(said);
  return read.success ? read.data : 'other';
}

/** The view for a page that does not know TinyASR: it runs as a fast engine, and only Google's two models are offered, where one of them is what was picked or runs. */
function withoutTiny({ lighter: _lighter, runtime, choice, ...rest }: VoiceEngineView): VoiceEngineView {
  const options = choice?.options.filter(option => option.id === 'google' || option.id === 'google-small') ?? [];
  return {
    ...rest,
    ...(runtime === undefined ? {} : { runtime: runtime.kind === 'tiny' ? { ...runtime, kind: 'native' } : runtime }),
    ...(choice !== undefined && options.length > 1 && options.some(option => option.id === choice.selected)
      ? { choice: { ...choice, options } }
      : {}),
  };
}

/** The engine view as it was before the fields the caller did not ask for: nothing in it an older page's strict schema does not know. */
export function engineAnswer({ stopWords, waiting, ...view }: VoiceEngineView, call: CallContext): VoiceEngineView {
  return {
    ...detailAnswer(asksFor(call, VOICE_TINY_QUERY) ? view : withoutTiny(view), call),
    ...(stopWords !== undefined && asksFor(call, VOICE_STOP_WORDS_QUERY) ? { stopWords } : {}),
    ...(waiting === true && asksFor(call, VOICE_WAITING_QUERY) ? { waiting } : {}),
  };
}

function detailAnswer(view: VoiceEngineView, call: CallContext): VoiceEngineView {
  if (wantsDetail(call)) return view;
  const { runtime, failure, choice, ...rest } = view;
  return {
    ...rest,
    ...(runtime === undefined ? {} : { runtime: plainRuntime(runtime) }),
    ...(failure === undefined ? {} : { failure: plainFailure(failure) }),
    ...(choice === undefined
      ? {}
      : { choice: { ...choice, options: choice.options.map(({ measured: _measured, ...option }) => option) } }),
  };
}

/** The reply voice view as it was before the fields the caller did not ask for. */
export function replyAnswer({ tooSlow, waiting, ...view }: ReplyVoiceView, call: CallContext): ReplyVoiceView {
  return {
    ...replyDetailAnswer(view, call),
    ...(tooSlow !== undefined && asksFor(call, VOICE_PACE_QUERY) ? { tooSlow } : {}),
    ...(waiting === true && asksFor(call, VOICE_WAITING_QUERY) ? { waiting } : {}),
  };
}

function replyDetailAnswer(view: ReplyVoiceView, call: CallContext): ReplyVoiceView {
  if (wantsDetail(call)) return view;
  const { runtime, failure, keepsUpTo: _keepsUpTo, ...rest } = view;
  return {
    ...rest,
    ...(runtime === undefined ? {} : { runtime: plainRuntime(runtime) }),
    ...(failure === undefined ? {} : { failure: plainFailure(failure) }),
  };
}
