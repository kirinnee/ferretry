/**
 * The small print of a voice row, kept behind its (i): the model's name, the numbers measured for it, the credit and licence its
 * makers ask for (complete, with their links), and the raw reason when an engine would not start. None of it is needed to choose or to
 * use the row, so none of it stands in the row; all of it stays reachable here, which is what a licence asks for.
 */
import type { VoiceEngineView } from '../../../contract/index.ts';
import { ModelNotice } from './model-notice.tsx';

/** The raw reason behind a line the row says in plain words (why another engine took over, what stopped, what failed). */
export function TechnicalDetail({ detail }: { readonly detail: string | undefined }) {
  if (detail === undefined) return null;
  return (
    <p className="m-0 break-words" data-voice-technical-detail="">
      Technical detail: {detail}
    </p>
  );
}

/** Settings › Voice mode › Speech on this machine: its model, its measured numbers, its credits and licences, and the raw reasons. */
export function EngineSmallPrint({ view }: { readonly view: VoiceEngineView }) {
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-1 border-t border-border pt-2" data-voice-engine-small-print="">
      <p className="m-0 font-semibold text-fg">Credits, licences and details</p>
      <p className="m-0" data-voice-engine-model="">
        Model: {view.label}.
      </p>
      {view.choice?.options.map(option => (
        <div key={option.id} className="flex min-w-0 flex-col gap-1" data-voice-engine-option={option.id}>
          {option.measured === undefined ? null : (
            <p className="m-0" data-voice-engine-measured="">
              {option.label}: {option.measured}
            </p>
          )}
          <p className="m-0" data-voice-engine-credit="">
            {option.credit}
          </p>
        </div>
      ))}
      {view.selfTest === undefined ? null : (
        <p className="m-0" data-voice-engine-selftest="">
          On its last start it loaded in {(view.selfTest.loadMs / 1000).toFixed(1)} s.
        </p>
      )}
      {view.speaker === undefined ? null : <ModelNotice notice={view.speaker.notice} whose="speaker" />}
      <TechnicalDetail detail={view.failure?.detail ?? view.runtime?.detail} />
    </div>
  );
}
