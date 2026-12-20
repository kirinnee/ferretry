import type { ReactNode } from 'react';

/** One titled panel of a project page tab. */
export function Section({
  title,
  icon,
  children,
}: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="kt-panel grid gap-sm p-panel" aria-label={title}>
      <h2 className="m-0 flex items-center gap-xs text-title font-semibold text-fg">
        {icon}
        {title}
      </h2>
      {children}
    </section>
  );
}
