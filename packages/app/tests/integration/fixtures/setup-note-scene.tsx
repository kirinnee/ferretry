/**
 * The browser entry for "a setup note draws its tone" (`setup-note-tone.visual.test.ts`): the real `SetupNote` in every tone
 * beside a plain `.kt-panel`, and one probe per tone token so a test can compare what the note's edge drew with the token itself.
 * It owns no look: the test sets the root attributes.
 *
 *   ?style=<id>&palette=<id>&mode=<light|dark>
 */
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import { createRoot } from 'react-dom/client';
import { SetupNote } from '../../../src/ui/setup-ui.tsx';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
root.setAttribute('data-style', params.get('style') ?? 'studio');
root.setAttribute('data-palette', params.get('palette') ?? 'studio');
root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');

const TONES = ['pend', 'ok', 'warn', 'err'] as const;

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="bg-bg text-fg" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16 }}>
    <div className="kt-panel" data-plain-panel="" style={{ padding: 12 }}>
      A plain panel.
    </div>
    {TONES.map(tone => (
      <SetupNote key={tone} name={tone} tone={tone} title={`A ${tone} note`}>
        Words under the title.
      </SetupNote>
    ))}
    {TONES.map(tone => (
      <span key={tone} data-probe={tone} style={{ color: `var(--${tone})` }} />
    ))}
  </main>,
);
