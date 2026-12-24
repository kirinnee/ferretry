import { useEffect, useState } from 'react';

/**
 * A hook that fetches a module the first time something WANTS it, and answers `null` until it is here. For a reading that only
 * some texts need (a link inside a file, the grammar of a quoted `fy-render` fence): the text is drawn at once as it is, and
 * the part that needs the module is drawn a moment later, when it has come. A fetch that fails is said once and leaves the
 * text as it was; it is asked again the next time something wants the module.
 */
export function lazyModule<Module>(load: () => Promise<Module>, what: string): (wanted: boolean) => Module | null {
  let loaded: Module | null = null;
  return function useLazyModule(wanted) {
    const [module, setModule] = useState<Module | null>(loaded);
    useEffect(() => {
      if (!wanted || module !== null) return undefined;
      let current = true;
      load().then(
        next => {
          loaded = next;
          if (current) setModule(next);
        },
        error => console.warn(`ferretry: ${what} did not load`, error),
      );
      return () => {
        current = false;
      };
    }, [wanted, module]);
    return wanted ? module : null;
  };
}
