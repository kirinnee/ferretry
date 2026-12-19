/**
 * Browser entry for the Restart buttons: the REAL Info "Settings" notice (Running with older settings — Restart to apply), the
 * Info "About this ferret" Restart, and the paused-restart panel's "Restart anyway", on the real tokens. No network.
 *
 *   ?style=<style id>&palette=<palette id>&mode=light|dark
 */
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { RestartRefused } from '../../../../app/features/header/ferret-operations.ts';
import { useRestartRefusal } from '../../../../app/features/header/restart-refusal.tsx';
import { InfoAbout } from '../../../../app/features/info/info-about.tsx';
import { InfoRelaunchRow } from '../../../../app/features/info/info-relaunch.tsx';
import { InfoSection } from '../../../../app/features/info/info-parts.tsx';
import { FerretSummarySchema } from '../../../../contract/index.ts';
import '../../../../app/features/header/ferret-actions.css';
import '../../../../app/features/info/info.css';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
root.setAttribute('data-style', params.get('style') ?? 'studio');
root.setAttribute('data-palette', params.get('palette') ?? 'studio');
root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');

const ferret = FerretSummarySchema.parse({
  id: 'wren',
  name: 'wren',
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work/a',
  state: 'working',
  createdAt: '2026-11-26T00:00:00.000Z',
  stateAt: '2026-11-26T00:00:00.000Z',
});

const refusal = new RestartRefused(
  {
    status: 'running',
    turn: 13,
    blockedBy: 'unknown',
    restartsWithCli: 0,
    items: [
      {
        kind: 'process',
        verdict: 'unknown',
        title: 'A program Ferretry doesn’t recognise is running',
        detail: 'fy-helper --watch',
        age: '24h',
        blocks: true,
      },
    ],
  },
  async () => ferret,
);

function Paused() {
  const { capture, panel } = useRestartRefusal(() => undefined, 'scene');
  // biome-ignore lint/correctness/useExhaustiveDependencies: held once, when the scene opens
  useEffect(() => void capture(refusal), []);
  return <div data-case="refusal">{panel}</div>;
}

function Scene() {
  return (
    <main className="mx-auto flex max-w-[420px] flex-col gap-4 p-4" data-case="restart-buttons">
      <div className="fy-info" data-case="settings-notice">
        <InfoSection title="Runtime">
          <InfoRelaunchRow
            onRestart={async () => true}
            read={{ kind: 'ready', settings: { current: false, reasons: ['settings'] } }}
          />
        </InfoSection>
      </div>
      <div className="fy-info" data-case="about">
        <InfoAbout ferret={ferret} onRestart={async () => true} subFerrets={[]} />
      </div>
      <Paused />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
