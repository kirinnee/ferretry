/**
 * A MENU THAT IS PUT AWAY WHEN A ROW IS RUN, as a ferret's Options menu is: shut, its panels stay mounted and hidden, so a
 * dialog a panel draws in place is on the page and seen by nobody. A plugin's test mounts its row in one and asks
 * {@link dialogSeen} after {@link runMenuRow}; the focus goes the way it goes in the real menu.
 */
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { FloatingHost } from '../ui/floating.tsx';
import { useDialogFocus } from '../ui/hooks/use-dialog-focus.ts';
import { interact, must } from './dom.ts';

export function ShuttingMenu({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement | null>(null);
  const close = useCallback((): void => setOpen(false), []);
  const { onKeyDown } = useDialogFocus(open, panel, close);
  return (
    <>
      <button data-shutting-menu-door="" onClick={() => setOpen(true)} type="button">
        Options
      </button>
      <div data-shutting-menu="" hidden={!open} onKeyDown={onKeyDown} ref={panel} role="menu" tabIndex={-1}>
        <button data-shutting-menu-close="" onClick={close} type="button">
          Shut
        </button>
        <FloatingHost dismiss={close} element={document.body} open={open}>
          {children}
        </FloatingHost>
      </div>
    </>
  );
}

const part = (name: string): HTMLElement =>
  must(document.querySelector<HTMLElement>(`[data-shutting-menu-${name}]`), name);

/** Opens the menu from its button, then runs a row as the menu does: the menu shuts first, in the same turn. */
export const runMenuRow = async (run: () => unknown): Promise<void> => {
  await interact(() => {
    part('door').focus();
    part('door').click();
  });
  await interact(async () => {
    part('close').click();
    await run();
  });
};

/** What a person sees of a dialog after the row: whether it stands outside the shut menu, and where the focus is. */
export const dialogSeen = (selector: string): { readonly seen: boolean; readonly focused: boolean } => {
  const dialog = document.querySelector<HTMLElement>(selector);
  return {
    seen: dialog !== null && dialog.closest('[hidden]') === null,
    focused: dialog?.contains(document.activeElement) === true && dialog.matches('[tabindex]'),
  };
};

/** Whether the focus is back on the button the menu was opened from. */
export const focusBackOnMenuButton = (): boolean => document.activeElement === part('door');
