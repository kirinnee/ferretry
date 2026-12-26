/**
 * ONE KEY, ONE FIELD, as wide as the page. A paste is taken at once (`onKey`), Enter takes what was typed, and nothing says "Add".
 *
 * The key follows the app's one secret contract (`ui/secret-field.tsx`): it lives only in the field's own live value, never in React state,
 * an attribute, a name or a form. Hidden, it is a password input. SHOWN, it is a text area that wraps, so the WHOLE key is on screen on a
 * phone too; the two are never both filled, and showing it is the person's own press. Both are emptied when the page is hidden or left.
 */
import { SecretInput, SecretTextarea, useSecretField, useSecretTextarea } from '@ferretry/app/ui';
import { Eye, EyeOff } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';

export interface KeyFieldHandle {
  readonly read: () => string;
  readonly clear: () => void;
  readonly focus: () => void;
}

export function KeyField({
  label,
  placeholder = 'Paste it here',
  invalid,
  busy,
  describedBy,
  onKey,
  onFilled,
  handle,
}: {
  readonly label: string;
  readonly placeholder?: string;
  readonly invalid: boolean;
  /** The key is being asked about: it stays where it is and cannot be changed. */
  readonly busy: boolean;
  readonly describedBy: string;
  /** Take what is in the field now: a paste landed, or Enter (the person's own press). */
  readonly onKey: (how: 'paste' | 'enter') => void;
  /** Whether anything is typed. */
  readonly onFilled: (filled: boolean) => void;
  readonly handle: Ref<KeyFieldHandle>;
}): ReactNode {
  const [shown, setShown] = useState(false);
  const hidden = useSecretField(typed => typed.trim().length);
  const open = useSecretTextarea(typed => typed.trim().length);
  const field = shown ? open : hidden;
  const box = useRef<HTMLDivElement | null>(null);
  /** The key on its way from the one node to the other when the eye is pressed: held for that one commit, then dropped. */
  const moving = useRef('');
  const node = (): HTMLInputElement | HTMLTextAreaElement | null =>
    box.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-express-key]') ?? null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the eye was pressed, and only then.
  useEffect(() => {
    const target = node();
    if (target === null || moving.current === '') return;
    // The native setter plus an input event: React's own onChange counts it, and no value reaches an attribute.
    const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(target, moving.current);
    moving.current = '';
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.focus();
  }, [shown]);

  useEffect(() => onFilled(field.filled), [field.filled, onFilled]);
  useImperativeHandle(handle, () => ({
    read: field.read,
    clear: field.clear,
    focus: () => node()?.focus(),
  }));

  const shared = {
    'data-express-key': '',
    'aria-label': label,
    'aria-describedby': describedBy,
    'aria-invalid': invalid || undefined,
    className: 'kt-input fy-ex-key__input',
    placeholder,
    readOnly: busy,
    // The paste lands in the field first, then it is read from there: no copy of it is taken from the clipboard event.
    onPaste: () => setTimeout(() => onKey('paste'), 0),
    onKeyDown: (event: { key: string; preventDefault: () => void }) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      onKey('enter');
    },
  } as const;
  return (
    <div className="fy-ex-key" ref={box} data-invalid={invalid ? '' : undefined} data-shown={shown ? '' : undefined}>
      {shown ? <SecretTextarea field={open} rows={1} {...shared} /> : <SecretInput field={hidden} {...shared} />}
      <button
        type="button"
        className="fy-ex-key__eye"
        aria-label={shown ? 'Hide it' : 'Show all of it'}
        aria-pressed={shown}
        data-express-eye=""
        onClick={() => {
          moving.current = field.read();
          setShown(now => !now);
        }}
      >
        {shown ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
      </button>
    </div>
  );
}
