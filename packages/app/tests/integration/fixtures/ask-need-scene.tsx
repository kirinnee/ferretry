/**
 * The browser entry for "the answers of an item" (Got it as the answer): the app's OWN style entry (the looks, and every plugin's stylesheet
 * through `generated/plugin-styles.css`, as the PWA loads them) and nothing else. The scene imports no stylesheet of the agenda itself, so a
 * rule the agenda forgets to import in its `app/styles.css` shows here as the look's own (Paint's brush marks).
 *
 * The markup is what `AskNeed` draws for its answers (`.fy-ask-page__answers` > the shared Button with `.fy-ask-choice`, the marking `data-got-it`
 * on one "Got it" answer and the primary variant): the component itself belongs to the agenda, which another package reaches only through its
 * contract, so the unit rows (`ask-need-got-it.test.tsx`) pin what the component draws. Made-up words.
 *
 *   ?theme=<family>-<mode>   ?style=<pack>
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import { Button } from '../../../src/ui/primitives.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const Answer = ({
  id,
  label,
  gotIt = false,
}: {
  readonly id: string;
  readonly label: string;
  readonly gotIt?: boolean;
}) => (
  <Button
    className="fy-ask-choice"
    data-answer={id}
    data-got-it={gotIt ? '' : undefined}
    type="button"
    variant={gotIt ? 'primary' : 'secondary'}
  >
    <span className="fy-ask-choice__words">
      <span className="fy-ask-choice__top">
        <span className="fy-ask-choice__label">{label}</span>
      </span>
    </span>
  </Button>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 24, padding: 16 }}>
    <section data-scene="got-it">
      <p>The harbour timetable is updated.</p>
      <div className="fy-ask-page__answers">
        <Answer gotIt id="got-it" label="Got it" />
      </div>
    </section>
    <section data-scene="choice">
      <p>Which timetable should it use?</p>
      <div className="fy-ask-page__answers">
        <Answer id="a" label="Keep the old times" />
        <Answer id="b" label="Use the new times" />
      </div>
    </section>
    <section data-scene="allow">
      <p>It wants to write to the harbour file.</p>
      <div className="fy-ask-page__answers">
        <Answer id="allow" label="Allow this once" />
      </div>
    </section>
  </div>,
);
