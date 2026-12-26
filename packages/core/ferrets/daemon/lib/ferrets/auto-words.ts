/** The sentences of a start that asked Ferretry to choose (`--auto`) and could not be served: never the default runtime. */
/** `auto` and a named runtime or login together: the caller already chose. */
export const AUTO_NAMES_NOTHING =
  '--auto picks the runtime and the login; do not name one with it. Nothing was started. Run `fy recommend` to see the ready models.';
/** Nobody could choose (Pack mode off, not running, late, or it threw): never the default runtime. */
export const AUTO_NO_CHOOSER =
  '--auto could not choose a model (Pack mode is off, or did not answer in time), so nothing was started. Run `fy recommend` to see the ready models, then start with --runtime <name>.';
/** Nobody could say, before a start, what `--auto` will use: shown as one line, and the start still decides for itself. */
export const AUTO_NO_PREVIEW = 'Could not show beforehand what auto will use.';
