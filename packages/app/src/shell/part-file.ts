/**
 * A VIEW WHOSE FILE COULD NOT BE HAD. A part of the app is a file the page asks for the first time it is drawn. A page left open over
 * updates holds an old list of those files; a part it never opened can be one the site no longer has (the device keeps only the release
 * before this page's). The browser then fails the import with its own words, which differ by browser, and nothing else about the
 * failure says it is the file: a real fault of the part throws something of its own. So only these words count — an error of the part
 * must keep the words it has always had.
 *
 * Chrome: "Failed to fetch dynamically imported module: <address>" (also when the site answered with a page instead of a script).
 * Firefox: "error loading dynamically imported module: <address>". Safari: "Importing a module script failed." The build's own preload
 * helper: "Unable to preload CSS for <address>".
 */
const FILE_FAILURE = /dynamically imported module|importing a module script failed|unable to preload/i;

export function isFileFailure(error: unknown): boolean {
  return error instanceof Error && FILE_FAILURE.test(error.message);
}
