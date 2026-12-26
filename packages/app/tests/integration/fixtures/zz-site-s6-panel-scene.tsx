/** THROWAWAY (website pictures): the SHIPPED walled plugin frame running a tiny plugin half over a fake daemon port. Nothing else. */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useFramePaint } from '../../../src/loading/panels.tsx';
import { PluginFrame } from '../../../src/loading/plugin-frame.tsx';
import { DaemonWall } from '../../../src/loading/wall.ts';
import { swatchAttributes } from '../../../src/theme/catalog.ts';

const params = new URLSearchParams(window.location.search);
const name = params.get('theme') ?? 'studio-light';
const root = document.documentElement;
const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
root.setAttribute('data-style', style);
root.setAttribute('data-palette', palette);
root.setAttribute('data-mode', mode);
root.setAttribute('data-theme', name);

const WALL = new DaemonWall('ws', { request: async () => ({ status: 200, body: {} }), listen: () => () => undefined });

function Stand() {
  const [source, setSource] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(120);
  const paint = useFramePaint();
  useEffect(() => { void fetch('/game-half.js').then(r => r.text()).then(setSource); }, []);
  return (
    <section data-shot="" style={{ boxSizing: 'border-box', width: '100%', maxWidth: 360, padding: 12 }}>
      {source === undefined ? null : (
        <PluginFrame height={Math.min(600, Math.max(40, height))} mode="mount" onFailed={() => undefined} onResize={setHeight} paint={paint} view={{ section: 'panels', id: 'game', props: {} }} pluginId="tic-tac-toe" source={source} title="tic-tac-toe game" wall={WALL} />
      )}
    </section>
  );
}
const el = document.getElementById('root');
if (el === null) throw new Error('no #root');
createRoot(el).render(<Stand />);
