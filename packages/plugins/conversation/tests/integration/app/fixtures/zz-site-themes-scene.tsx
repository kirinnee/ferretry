/** THROWAWAY (never merged): the REAL Look pickers (style cards, palette chips) and the REAL chat in three looks side by side. ?piece=picker|side */
import { type Look, lookAttributes, PalettePicker, StylePicker } from '../../../../../../app/src/shell/appearance-pickers.tsx';
import { ReferenceSurfaceProvider } from '@ferretry/app';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PALETTES, STYLES, defaultPaletteOf, type PaletteId, type StyleId } from '../../../../../../app/src/theme/catalog.ts';
import { conversationEntries } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { params, text } from './zz-site-common.tsx';

const piece = params.get('piece') ?? 'picker';
const mode = (params.get('theme') ?? 'studio-light').endsWith('dark') ? 'dark' : 'light';
const DAEMON = 'daemon-site';
const SESSION = 'mvsite00-5e7d0b1e';
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });

const SHOWN: readonly StyleId[] = ['studio', 'neo', 'paint', 'glass', 'swiss', 'retro'] as StyleId[];

function Picker() {
  const [style, setStyle] = useState<StyleId>('studio' as StyleId);
  const [palette, setPalette] = useState<PaletteId>('studio' as PaletteId);
  return (
    <div id="shot" style={{ boxSizing: 'border-box', display: 'grid', gap: 16, margin: '16px auto', maxWidth: 760, padding: 16 }}>
      <StylePicker keepPalette mode={mode} onChange={setStyle} palette={palette} styles={STYLES.filter(s => SHOWN.includes(s.id))} value={style} />
      <PalettePicker onChange={setPalette} palettes={PALETTES} style={style} value={palette} />
    </div>
  );
}

const entries = conversationEntries([
  text(1, 'user', 'Fix the empty email on the login form.'),
  text(
    2,
    'assistant',
    [
      'Done. An empty email now shows the error and nothing is sent.',
      '',
      '- moved the check before the request',
      '- added a test for the empty case',
      '',
      '```ts',
      'if (!email) return showError("Email is required");',
      '```',
    ].join('\n'),
  ),
]);

const LOOKS: readonly (Look & { readonly name: string })[] = [
  { name: 'Studio', style: 'studio' as StyleId, palette: defaultPaletteOf('studio' as StyleId), mode },
  { name: 'Neo', style: 'neo' as StyleId, palette: defaultPaletteOf('neo' as StyleId), mode: 'dark' },
  { name: 'Paint', style: 'paint' as StyleId, palette: defaultPaletteOf('paint' as StyleId), mode },
];

function Side() {
  return (
    <div id="shot" style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', margin: '16px auto', maxWidth: 1240, padding: 16 }}>
      {LOOKS.map(look => (
        <div
          key={look.name}
          {...lookAttributes(look)}
          className="bg-bg text-fg"
          style={{ border: '1px solid var(--border)', borderRadius: 14, display: 'flex', flexDirection: 'column', height: 372, overflow: 'hidden' }}
        >
          <div className="scene-chat-look" style={{ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, position: 'relative' }}>
            <ReferenceSurfaceProvider surface={surface}>
              <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
            </ReferenceSurfaceProvider>
          </div>
        </div>
      ))}
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(piece === 'side' ? <Side /> : <Picker />);
