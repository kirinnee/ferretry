/**
 * The browser entry for "the answers of an item" (Got it as the answer): the REAL `AskNeed`, with the app's own style entry (the looks, and every
 * plugin's stylesheet as the PWA loads them) and nothing the product does not import: the scene loads no stylesheet of the agenda itself, so a rule
 * the product forgets to import shows here as the look's own. Made-up words: one item whose ONE answer is "Got it", one with a choice, one whose
 * answer ALLOWS something.
 *
 *   ?theme=<family>-<mode>   ?style=<pack>
 */
import { createRoot } from 'react-dom/client';
import '../../../../../../app/src/styles/index.css';
import '../../../../../../app/src/ui/design-system.css';
import { AskNeed } from '../../../../app/features/agenda/ask-need.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
const none = (): void => undefined;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 24, padding: 16 }}>
    <section data-scene="got-it">
      <AskNeed choices={[{ key: 'got-it', label: 'Got it', onPress: none }]} disabled={false} pressed={null}>
        <p>The harbour timetable is updated.</p>
      </AskNeed>
    </section>
    <section data-scene="choice">
      <AskNeed
        choices={[
          { key: 'a', label: 'Keep the old times', onPress: none },
          { key: 'b', label: 'Use the new times', onPress: none, recommended: true },
        ]}
        disabled={false}
        pressed={null}
      >
        <p>Which timetable should it use?</p>
      </AskNeed>
    </section>
    <section data-scene="allow">
      <AskNeed choices={[{ key: 'allow', label: 'Allow this once', onPress: none }]} disabled={false} pressed={null}>
        <p>It wants to write to the harbour file.</p>
      </AskNeed>
    </section>
  </div>,
);
