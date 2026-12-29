import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * Exemption of `context-imports` — the Durian build seam, for the shell's two build proofs. The shell's browser scenes are built with
 * Bun, so they must resolve `durian-markdown` EXACTLY as the app's Vite build does (`durianBun.source`, the same stand-ins and lists),
 * and the bundle test must read the ONE record of the pin (`durianBuild.pin`): a copy of either in the shell would be a second place
 * for the version to be wrong. Only these two files may, and only this one module of Conversation.
 */
export function durianSceneExemption(edge: ImportEdge): boolean {
  return (
    edge.fromPkg.name === '@ferretry/app' &&
    /\/packages\/app\/tests\/(?:support\/browser\/build-scene|integration\/durian-bundle(?:\.test)?)\.ts$/u.test(
      edge.from,
    ) &&
    /\/plugins\/conversation\/app\/vite-durian\.ts$/u.test(edge.specifier)
  );
}
