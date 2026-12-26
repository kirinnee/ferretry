/**
 * The browser entry for the + menu on a phone: one + button at the right of a top row opens a ContextMenu with a filter field and
 * twelve rows, exactly as the chat's + menus do. `?theme=<family>-<mode>`. The open state is echoed in `data-open`.
 */
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ContextMenu, type ContextMenuItem } from '../../../src/ui/context-menu.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const ITEMS: readonly ContextMenuItem[] = Array.from({ length: 12 }, (_, index) => ({
  key: `row-${index + 1}`,
  label: `Row ${index + 1}`,
  onSelect: () => {},
}));

const Scene = () => {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0, y: 0 });
  const button = useRef<HTMLButtonElement | null>(null);
  return (
    <div data-open={open ? 'yes' : 'no'}>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: 12 }}>
        <span>Chat</span>
        <button
          ref={button}
          type="button"
          aria-label="Add"
          data-plus=""
          onClick={event => {
            const box = event.currentTarget.getBoundingClientRect();
            setAnchor({ x: box.right, y: box.bottom });
            setOpen(true);
          }}
        >
          +
        </button>
      </div>
      <ContextMenu
        open={open}
        anchor={anchor}
        items={ITEMS}
        onClose={() => setOpen(false)}
        ariaLabel="Add to the chat"
        triggerRef={button}
        filterLabel="Filter"
      />
    </div>
  );
};

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
