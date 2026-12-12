/**
 * The browser entry for the ask page's answer buttons: the REAL design-system `Button` under the REAL `ask-list.css`, with
 * a very long option label (a ferret's own words) so the layout can be measured on a phone.
 *
 *   ?busy=1   the first answer is working (its spinner is in the button's icon slot)
 */
import { Button } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';
import '../../../../app/features/agenda/ask-list.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const LONG =
  'Yes, go ahead and merge it now, then delete the branch and tell the other ferrets that the release can start';

function Scene() {
  const busy = params.get('busy') === '1';
  return (
    <main className="fy-ask-page" data-ask-page="">
      <h1 className="fy-ask-page__title">Merge the release branch?</h1>
      <section aria-label="Answer" className="fy-ask-page__section">
        <div className="fy-ask-page__answers">
          <Button busy={busy} data-primary="" type="button">
            {LONG}
          </Button>
          <Button type="button">No</Button>
        </div>
        <div className="fy-ask-page__tools">
          <Button type="button">Skip</Button>
          <Button type="button">In 1 hour</Button>
          <Button type="button">In 4 hours</Button>
          <Button type="button">Tomorrow</Button>
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
