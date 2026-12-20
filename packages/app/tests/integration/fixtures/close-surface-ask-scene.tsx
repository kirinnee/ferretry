/**
 * The browser entry for the shared close ask over fake data (the real `Dialog`, the real stylesheet).
 *
 *   ?theme=<family>-<mode>   the theme the page is drawn in
 *   ?who=ferret|job          who is using the terminal (default ferret)
 *
 * The ask opens at once over a stand-in tab strip. Each answer is recorded in `[data-answer]` (`keep` | `close`).
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CloseSurfaceAsk } from '../../../src/ui/close-surface-ask.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const WORDS =
  params.get('who') === 'job'
    ? 'vim is running in this terminal. Closing stops it.'
    : 'Kit is using this terminal. Closing stops its command.';

const Scene = () => {
  const [open, setOpen] = useState(true);
  const [answer, setAnswer] = useState('');
  return (
    <div style={{ padding: 16 }}>
      <p style={{ margin: 0 }}>build · server · logs</p>
      <output data-answer="">{answer}</output>
      <CloseSurfaceAsk
        message={WORDS}
        onClose={() => {
          setAnswer('close');
          setOpen(false);
        }}
        onKeep={() => {
          setAnswer('keep');
          setOpen(false);
        }}
        open={open}
        title="Close build?"
      />
    </div>
  );
};

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
