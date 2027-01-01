/**
 * THE SCENE COMPILER, AS THE READER OF A STATE, CLASS OR ER DIAGRAM SEES IT: it finds nothing wrong. Durian reads the diagram's own small language
 * and then lays the whole picture out only to hear its complaints, which put the compiler (+81 KB gzip) into the worker. The reading alone is done
 * there; the page lays the picture out once, where it is drawn, and shows the code where that finds something wrong (`late-diagram.tsx`).
 */
export const compileScene = (): { readonly errors: readonly never[]; readonly warnings: readonly never[] } => ({
  errors: [],
  warnings: [],
});
