/**
 * The ONE sentence that says what approving an added plugin does and does not protect. The approval ask shows it; `docs/code-plugins.md`
 * and `docs/security.md` quote it word for word, and `tests/unit/boundary-docs.test.ts` fails when either stops. It is the claim
 * the built-file check is held to: a closed list of the ways a program can load or run code is impossible (reflection, a spawn of
 * the same Bun on any file, `WebAssembly`, a native library), so the check is a net and a prompt, never a boundary.
 */
export const PLUGIN_TRUST_SENTENCE =
  "Approving a plugin trusts its author with your user's rights: Ferretry checks what it can see before it runs, but that check is best-effort, not a jail. A real boundary needs OS limits or a jail, and neither is built yet.";
