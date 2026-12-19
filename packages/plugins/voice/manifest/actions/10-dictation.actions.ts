/**
 * Dictation clean-up: the one JSON exchange a browser cannot perform (`POST /v1/stt/enhance`: a transcript repaired by a
 * hosted chat model, spending a key only the daemon holds, R626: no audio crosses the daemon; a person's act, since a ferret
 * may not trigger a paid call unattended), and the verbs that run it.
 */
import { route, verb } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('POST /v1/stt/enhance', {
      minimum: 'operator',
      caller: 'person',
      audit: {
        skip: 'not recorded today (no rule in lib/audit/routes.ts); the payload is dictated speech and is never logged',
      },
      guard: { none: 'the dictated transcript and its repaired copy; no pane, page or vault text' },
      naturallyIdempotent:
        'a pure function of the transcript sent: it keeps no state and a repeat returns a repaired copy; a repeat spends one more call',
    }),
  ],
  cli: [
    verb('voice [text...]', {
      summary: 'clean up dictated text through the enhancement provider (same as voice enhance)',
      args: [{ name: 'text', help: 'the text to clean up', variadic: true }],
      options: [
        { flag: '-m, --model <model>', help: 'the enhancement model to use instead of the provider default' },
        { flag: '-t, --term <term>', help: 'a proper noun the model keeps mangling; repeat for each (default: [])' },
        { flag: '-c, --context <text>', help: 'what the dictation is about, to disambiguate homophones' },
        { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
      ],
    }),
    verb('voice enhance', {
      summary: 'clean up dictated text — punctuation, casing and proper nouns',
      args: [{ name: 'text', help: 'the text to clean up', variadic: true }],
      options: [
        { flag: '-m, --model <model>', help: 'the enhancement model to use instead of the provider default' },
        { flag: '-t, --term <term>', help: 'a proper noun the model keeps mangling; repeat for each (default: [])' },
        { flag: '-c, --context <text>', help: 'what the dictation is about, to disambiguate homophones' },
        { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
      ],
    }),
  ],
});
