/** The folder that holds Ferretry's own `pkill` and `killall` (docs/ferret-limits.md, "pkill and killall"). */
export interface OwnKillApi {
  /**
   * Additive: the absolute folder that holds Ferretry's own `pkill` and `killall`, after making sure both files are there
   * (written again when one is gone or the daemon's own number changed), or `undefined` when the folder is not private or a file
   * cannot be written (a ferret then has the real tools, as before). It never throws. Terminals puts it first on the `PATH`
   * of what an AGENT opens, so a ferret's terminals and jobs find the same pair as its pane: one owner, one copy of the files.
   */
  ownKillFolder?(): Promise<string | undefined>;
}
