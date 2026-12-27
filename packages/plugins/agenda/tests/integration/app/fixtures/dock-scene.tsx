/** The answers row over a stand-in message box, for the real-browser rows of `packages/app/tests/realworld/dock-answers.realworld.test.ts`. Made-up words only. */
import { createRoot } from 'react-dom/client';
import '../../../../app/styles.css';
import { DockAnswers } from '../../../../app/features/agenda/dock-answers.tsx';

const params = new URLSearchParams(window.location.search);
// ?style=paint&palette=watercolour&mode=dark|light draws the Paint look; without them the studio theme of ?theme.
if (params.get('style') !== null) {
  document.documentElement.dataset.style = params.get('style') as string;
  document.documentElement.dataset.palette = params.get('palette') ?? 'watercolour';
  document.documentElement.dataset.mode = params.get('mode') ?? 'dark';
} else document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const SETS: Record<string, string[]> = {
  short: ['Cloud', 'Home server', 'Skip'],
  long: [
    'Move everything to the new cloud account this week, including the old archive',
    'Keep the home server as it is and revisit the plan after the holidays are over',
    'Ask the whole team first and then decide together which of the two plans to follow',
  ],
  twoline: ['Move it to the new cloud', 'Keep the home server as it is'],
  one: ['Yes, do it'],
  two: [
    'Move everything to the new cloud account this week, including the old archive and the shared folders',
    'Keep it',
  ],
};
const labels = SETS[params.get('set') ?? 'short'] as string[];
createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh' }}>
    <div id="item" style={{ flex: '1 1 auto', overflow: 'auto', padding: 16 }}>
      <h2>Where should the photos live?</h2>
      <p>The item stand-in: its words scroll here while the answers stand on the box.</p>
    </div>
    <div className="fy-ask-reply" id="reply">
      <DockAnswers
        choices={labels.map((label, at) => ({
          key: `c${at}`,
          label,
          onPress: () => undefined,
          ...(at === (labels.length === 1 || params.get('set') === 'long' ? 0 : 1) ? { recommended: true } : {}),
        }))}
        disabled={false}
        pressed={null}
      />
      <div>
        <div
          className="fy-chat-input"
          id="box"
          style={{
            border: '1px solid #888',
            borderRadius: 12,
            height: 56,
            margin: '0 var(--ask-dock-gutter) 8px',
            padding: 8,
          }}
        >
          Reply to the ferret…
        </div>
      </div>
    </div>
  </div>,
);
