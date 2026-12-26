/**
 * ONE PRESS TO THE FAST VOICE, drawn in a real browser (`fast-voice.tsx`): the row on top of Settings › Voice mode and the notice above
 * the composer during a call, over a made-up machine whose hearing and reply voice run the slow engine.
 * `?part=row|notice` `&state=offer|switching|failed` `&theme=<family>-<mode>`. Everything on screen is made up.
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ReplyVoiceView, VoiceEngineView } from '../../../../contract/index.ts';
import { FastVoiceNotice, FastVoiceRow } from '../../../../app/features/settings/fast-voice.tsx';
import '../../../../app/components/voice-mode.css';
import '../../../../app/features/settings/voice-settings.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const part = params.get('part') ?? 'row';
const state = params.get('state') ?? 'offer';

const SLOW = { kind: 'wasm' as const, threads: 1, sentence: 'Hearing runs the slow way.', upgradeBytes: 699_000_000 };
const engine = (patch: Partial<VoiceEngineView> = {}): VoiceEngineView => ({
  state: 'ready',
  machine: 'Studio Mac',
  label: 'Parakeet',
  sizeBytes: 699_000_000,
  doneBytes: 699_000_000,
  loaded: false,
  runtime: SLOW,
  ...patch,
});
const reply = (patch: Partial<ReplyVoiceView> = {}): ReplyVoiceView => ({
  state: 'ready',
  machine: 'Studio Mac',
  label: 'Kokoro 82M',
  sizeBytes: 164_000_000,
  doneBytes: 164_000_000,
  loaded: false,
  runtime: { ...SLOW, upgradeBytes: 164_000_000 },
  ...patch,
});

/** The made-up machine for the notice: a press starts both installs; "switching" keeps them going, "failed" lets one end slow. */
let started = false;
let done = 0;
const client = {
  call: async (route: string) => {
    if (route === 'POST /v1/voice/engine/install' || route === 'POST /v1/voice/reply-voice/install') started = true;
    const downloading = started && state === 'switching';
    if (downloading) done = Math.min(done + 120_000_000, 560_000_000);
    if (route.endsWith('/voice/engine') || route.endsWith('/voice/engine/install'))
      return downloading ? engine({ state: 'installing', doneBytes: done, runtime: undefined }) : engine();
    if (route.endsWith('/voice/reply-voice') || route.endsWith('/voice/reply-voice/install'))
      return downloading
        ? reply({ state: 'installing', doneBytes: Math.round(done / 4), runtime: undefined })
        : state === 'failed' && started
          ? reply()
          : started
            ? reply({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } })
            : reply();
    return {};
  },
  socket: () => ({ send: () => undefined, close: () => undefined }),
};

function Row() {
  const [e, setE] = useState(engine());
  const [r, setR] = useState(reply());
  const press = (): void => {
    if (state === 'switching') {
      setE(engine({ state: 'installing', doneBytes: 300_000_000, runtime: undefined }));
      setR(reply({ state: 'installing', doneBytes: 100_000_000, runtime: undefined }));
    } else if (state === 'failed') {
      // Hearing switched; the reply voice did not and keeps the slow engine.
      setE(engine({ runtime: { ...SLOW, kind: 'native', upgradeBytes: undefined } }));
    }
  };
  return (
    <div className="fy-vs-body" style={{ padding: 16 }}>
      <FastVoiceRow busy={false} engine={e} installEngine={press} installReply={() => undefined} reply={r} />
    </div>
  );
}

function Scene() {
  return (
    <main style={{ boxSizing: 'border-box', minHeight: '100vh', padding: 8 }}>
      {part === 'row' ? <Row /> : <FastVoiceNotice client={client as never} />}
    </main>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
