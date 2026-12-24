// A throwaway picture entry: the real DictationSettings with its default settings.
import { createRoot } from 'react-dom/client';
import { DictationSettings } from '../../../../app/features/settings/dictation-settings.tsx';
import { DEFAULT_STT_SETTINGS } from '../../../../app/lib/stt/stt-settings.ts';
import { AVAILABLE_RECOGNITION } from '../../../support/app/browser-recognition.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[760px] p-4" data-scene-ready="">
      <DictationSettings
        settings={DEFAULT_STT_SETTINGS}
        update={() => undefined}
        persisted={true}
        recognitionSupport={AVAILABLE_RECOGNITION}
      />
    </div>,
  );
