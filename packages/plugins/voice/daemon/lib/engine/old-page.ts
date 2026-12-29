/**
 * WHAT A PAGE THAT DOES NOT ASK FOR IT NEVER GETS. The engine and reply voice views gained optional fields (`runtime.detail`,
 * `failure.detail`, `choice.options[].measured`). Their schemas are strict, so a page opened BEFORE an update refuses an answer with
 * a field it does not know, and Talk then says the machine cannot be reached until the page is reloaded. A page that wants the new
 * fields says so (`?detail=1` on every request that answers with a view: read, install, cancel, remove); any other caller gets the
 * answer in exactly the shape it always had. A page that asks of a daemon that does not know the flag simply gets no new field.
 * `stopWords` and `tooSlow` came later than those and have flags of their own, because the pages in between already ask for `detail`.
 */
import type { CallContext } from '@ferretry/kernel/contract';
import type { ReplyVoiceView, VoiceEngineView, VoiceFailure, VoiceRuntime } from '../../../contract/index.ts';
import { VOICE_DETAIL_QUERY, VOICE_PACE_QUERY, VOICE_STOP_WORDS_QUERY } from '../../../contract/index.ts';

/** Whether the caller asked for the fields an older page does not know. */
const wantsDetail = (call: CallContext): boolean => call.request.query.get(VOICE_DETAIL_QUERY)?.[0] === '1';

const plainRuntime = ({ detail: _detail, ...rest }: VoiceRuntime): Omit<VoiceRuntime, 'detail'> => rest;
const plainFailure = ({ detail: _detail, ...rest }: VoiceFailure): Omit<VoiceFailure, 'detail'> => rest;

/** The engine view as it was before the fields the caller did not ask for: nothing in it an older page's strict schema does not know. */
export function engineAnswer({ stopWords, ...view }: VoiceEngineView, call: CallContext): VoiceEngineView {
  const known = detailAnswer(view, call);
  const asked = call.request.query.get(VOICE_STOP_WORDS_QUERY)?.[0] === '1';
  return stopWords !== undefined && asked ? { ...known, stopWords } : known;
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
export function replyAnswer({ tooSlow, ...view }: ReplyVoiceView, call: CallContext): ReplyVoiceView {
  const known = replyDetailAnswer(view, call);
  const asked = call.request.query.get(VOICE_PACE_QUERY)?.[0] === '1';
  return tooSlow !== undefined && asked ? { ...known, tooSlow } : known;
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
