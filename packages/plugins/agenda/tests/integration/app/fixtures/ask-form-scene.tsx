/**
 * The browser entry for the form of an agenda round: the REAL `AskForm` in the ask page's own sheet, with made-up fields.
 * A test makes the picks itself, with real clicks. `?words=1` shows the line about words left in the message box.
 * `?theme=<family>-<mode>`.
 */
import { createRoot } from 'react-dom/client';
import { AskForm } from '../../../../app/features/agenda/ask-form.tsx';
import '../../../../app/features/agenda/ask-page.css';
import type { FormField } from '../../../../app/lib/form-values.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const FIELDS = [
  {
    id: 'region',
    type: 'one',
    label: 'Which region should the night job run in?',
    options: [
      { label: 'Europe', description: 'Data stays in Europe' },
      { label: 'United States', description: 'The cheapest of the two' },
    ],
    recommended: ['United States'],
  },
  {
    id: 'alerts',
    type: 'many',
    label: 'Which alerts do you want?',
    options: [{ label: 'A page', description: 'Wakes you up' }, { label: 'A mail' }, { label: 'A chat note' }],
  },
  { id: 'restart', type: 'yesno', label: 'May it restart at night?', recommended: ['Yes'] },
  {
    id: 'size',
    type: 'one',
    label: 'Which size?',
    options: ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Giant'].map(label => ({ label })),
  },
  { id: 'note', type: 'text', label: 'Anything else the ferret should know?' },
] as unknown as readonly FormField[];

const owner = {};
const key = 'scene/A9/form';

const mountPoint = document.getElementById('root') as HTMLElement;
createRoot(mountPoint).render(
  <section aria-label="Open ask" className="fy-ask-page" data-ask-page="">
    <article
      className="kt-panel fy-ask-sheet"
      style={{ padding: '1rem', overflow: 'visible', flex: 'none', height: 'auto', maxHeight: 'none' }}
    >
      <h1 className="fy-ask-page__title">Night settings</h1>
      <section aria-label="What I need from you" className="fy-ask-need">
        <h2 className="fy-ask-part__label fy-ask-need__label">What I need from you</h2>
        <AskForm
          disabled={false}
          fields={FIELDS}
          keptKey={key}
          onSend={() => {}}
          owner={owner}
          sending={false}
          wordsStay={params.get('words') === '1'}
        />
      </section>
    </article>
  </section>,
);
