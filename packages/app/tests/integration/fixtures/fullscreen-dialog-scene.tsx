/** Full-screen Dialog test page, fake public data only. ?dismissible=1, ?long=1, ?theme=studio-dark. */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Dialog } from '../../../src/ui/dialog.tsx';
import { ActionRow } from '../../../src/ui/action-row.tsx';
import { Button } from '../../../src/ui/primitives.tsx';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const Scene = () => {
  const [open, setOpen] = useState(params.has('initial'));
  const [nested, setNested] = useState(params.has('nested'));
  const [backgroundClicks, setBackgroundClicks] = useState(0);
  const [dismissible, setDismissible] = useState(params.has('dismissible'));
  return (
    <main style={{ minHeight: '300vh', padding: 24 }}>
      <Button data-open onClick={() => setOpen(true)}>
        Open request
      </Button>
      <Button data-background onClick={() => setBackgroundClicks(value => value + 1)}>
        Behind the request
      </Button>
      <output data-background-clicks>{backgroundClicks}</output>
      <Dialog
        open={open}
        variant="fullscreen"
        dismissible={dismissible}
        onClose={() => setOpen(false)}
        title="Sign-in request"
        closeLabel="Close request"
        footer={
          <div style={{ width: '100%', maxWidth: '32rem', marginInline: 'auto' }}>
            <ActionRow
              secondary={
                <Button data-dismiss onClick={() => setOpen(false)}>
                  Dismiss request
                </Button>
              }
              primary={
                <Button variant="primary" data-answer onClick={() => setOpen(false)}>
                  Allow sign-in
                </Button>
              }
            />
          </div>
        }
      >
        <div style={{ width: '100%', maxWidth: '32rem', margin: 'auto' }}>
          <p className="text-fg-soft">A ferret needs your approval</p>
          <h1 className="text-display font-display font-semibold my-4">Allow Asiya to sign in?</h1>
          <p className="mb-6">Review the account and place before you answer.</p>
          <dl className="kt-panel p-panel mb-6">
            <dt>Account</dt>
            <dd className="mb-3">Project notes</dd>
            <dt>Site</dt>
            <dd className="mb-3">notes.example.test</dd>
            <dt>Profile</dt>
            <dd>Personal</dd>
          </dl>
          <Button data-details onClick={() => setNested(true)}>
            Request details
          </Button>
          <label className="flex gap-2 mt-6 text-cell text-fg-soft">
            <input type="checkbox" checked={dismissible} onChange={event => setDismissible(event.target.checked)} />
            Allow Escape and Back (test page)
          </label>
          {params.has('long')
            ? Array.from({ length: 60 }, (_, index) => `Request detail ${index + 1}`).map(detail => (
                <p key={detail}>{detail}</p>
              ))
            : null}
        </div>
      </Dialog>
      <Dialog open={nested} onClose={() => setNested(false)} title="Request details" closeLabel="Close details">
        <p>This is fake public data for the shared Dialog test page.</p>
      </Dialog>
    </main>
  );
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <Scene />
  </StrictMode>,
);
