/** One section of the Time page: a title over its content, under a hairline. */
export function Section({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="tm-sec">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
