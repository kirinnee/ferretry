import { Button } from '../ui/primitives.tsx';

/**
 * THE WAY ON WHEN A PAGE'S OWN CODE DID NOT COME (a loader that does not end, a file that failed). It is a page load, not a second
 * import: a browser answers another `import()` of the same file with the first one's promise, the one still open or the one that
 * failed. Unsent words are kept: they are written on `pagehide`. Made only by the person's press.
 */
export const TryAgain = ({
  reload = () => window.location.reload(),
}: {
  readonly reload?: (() => void) | undefined;
}) => <Button onClick={reload}>Try again</Button>;
