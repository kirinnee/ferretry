/**
 * What the kernel may start for this plugin: the one program of the one run in flight, for as long as it runs. A tool's program
 * is a path in the Nix store that no manifest can name in advance, so the `tool-programs` spawn resolver answers only what
 * {@link permit} was handed and has not yet released. Nothing else of this plugin can start a program but `nix`.
 */
export class ProgramReach {
  private readonly held = new Map<string, number>();

  /** Allow `program` until the returned call is made (once; further calls do nothing). */
  permit(program: string): () => void {
    this.held.set(program, (this.held.get(program) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.held.get(program) ?? 1) - 1;
      if (left <= 0) this.held.delete(program);
      else this.held.set(program, left);
    };
  }

  /** What the resolver answers now. */
  programs(): readonly string[] {
    return [...this.held.keys()];
  }
}
