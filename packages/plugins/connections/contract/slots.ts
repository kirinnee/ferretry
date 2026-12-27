/**
 * THE SLOT CONNECTIONS OFFERS (§5.2: plugin screens offer their own, named `<plugin>.<name>`).
 *
 * `connections.tunnel-program` — on the Connection card, where the machine says its tunnel is switched on and its program
 * (`cloudflared`) is not there. Installing programs by a press is Onboarding's ("Computer tools": the right, the passkey, the one job), and
 * Connections must not know how that is drawn, so the card OFFERS the slot and mounts whatever panel is contributed. Neither half
 * imports the other's views; with no panel the card keeps its sentence and its link, and never an empty place or a dead button.
 */
export const TUNNEL_PROGRAM_SLOT = 'connections.tunnel-program' as const;

/** What the slot hands its panels: plain data and one callback (no framework type: this is a contract). */
export interface TunnelProgramSlotProps {
  /**
   * Told ONCE, carrying nothing, when the program is on the machine by a press made in THIS panel: the card then tries the tunnel again,
   * as if the person had pressed "Try again". Never told for an install somebody else pressed.
   */
  readonly onInstalled: () => void;
}

/** A narrowing for the panels: the props are untyped at the shell, so the panel checks what it reads. */
export function isTunnelProgramSlotProps(props: unknown): props is TunnelProgramSlotProps {
  return (
    typeof props === 'object' && props !== null && typeof (props as Record<string, unknown>).onInstalled === 'function'
  );
}
