import { Fragment, type ReactNode } from 'react';

/** A fact's value with a place to break after every "/", so a long folder wraps at a folder name and never in the middle of one. Text is unchanged (copy gives the plain path). */
export function NixValue({ value }: { readonly value: string }): ReactNode {
  const parts = value.split(/(?<=\/)/);
  return parts.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed split of one string, never reordered
    <Fragment key={index}>
      {index > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));
}
