/**
 * The browser entry for the menu of a chat line on a phone: a chat in its own layer (a list that scrolls, `isolation: isolate`),
 * and under it a bar with one button (Agenda) and a box to write in, both drawn in a later layer. The last two lines have a "⋯"
 * button that opens a ContextMenu with Edit, Cancel and Copy text, as a waiting message does. `?theme=<family>-<mode>`.
 * `data-open` and `data-chosen` echo what happened.
 */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ContextMenu, type ContextMenuItem } from '../../../src/ui/context-menu.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const LINES = Array.from({ length: 14 }, (_, index) => `Message ${index + 1} of the chat`);

const Scene = () => {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0, y: 0 });
  const [chosen, setChosen] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, []);
  const items: readonly ContextMenuItem[] = ['Edit', 'Cancel', 'Copy text'].map(label => ({
    key: label,
    label,
    onSelect: () => setChosen(label),
  }));
  return (
    <div
      data-open={open ? 'yes' : 'no'}
      data-chosen={chosen}
      style={{ display: 'flex', flexDirection: 'column', height: '100dvh', background: 'var(--bg, #fff)' }}
    >
      <div
        ref={list}
        data-chat=""
        style={{ flex: 1, overflowY: 'auto', isolation: 'isolate', position: 'relative', padding: 8 }}
      >
        {LINES.map((line, index) => (
          <div key={line} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 4px' }}>
            <span>{line}</span>
            {index >= LINES.length - 2 ? (
              <button
                type="button"
                aria-label={`Menu of ${line}`}
                data-line={index === LINES.length - 1 ? 'last' : 'second-last'}
                onClick={event => {
                  trigger.current = event.currentTarget;
                  const box = event.currentTarget.getBoundingClientRect();
                  setAnchor({ x: box.right, y: box.bottom });
                  setOpen(true);
                }}
              >
                ⋯
              </button>
            ) : null}
          </div>
        ))}
        <ContextMenu
          open={open}
          anchor={anchor}
          items={items}
          onClose={() => setOpen(false)}
          ariaLabel="Message actions"
          triggerRef={trigger}
          touch
        />
      </div>
      <div data-footer="" style={{ position: 'relative', zIndex: 2, background: 'var(--bg, #fff)', padding: 8 }}>
        <button
          type="button"
          data-agenda=""
          style={{ width: '100%', minHeight: 44 }}
          onClick={() => setChosen('Agenda')}
        >
          Agenda
        </button>
        <textarea aria-label="Message" rows={3} style={{ width: '100%', marginTop: 8 }} />
      </div>
    </div>
  );
};

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
