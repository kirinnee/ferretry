/**
 * THE SLOT CONNECTIONS OFFERS (§5.2: plugin screens offer their own, named `<plugin>.<name>`).
 *
 * `connections.tunnel-program` — on the Connection card, where the machine says its tunnel is switched on and its program
 * (`cloudflared`) is not there. Installing programs by a press is Onboarding's ("Computer tools": the right, the passkey, the one job), and
 * Connections must not know how that is drawn, so the card OFFERS the slot and mounts whatever panel is contributed. Neither half
 * imports the other's views; with no panel the card keeps its sentence and its link, and never an empty place or a dead button.
 */
export const TUNNEL_PROGRAM_SLOT = 'connections.tunnel-program' as const;

/**
 * Where the panel stands, for what the card shows beside it: `none` it draws nothing (nothing to load, or no right), `ready` its button
 * waits, `installing` it works, `failed` it says why not.
 */
export type TunnelProgramPanelState = 'none' | 'ready' | 'installing' | 'failed';

/** What the slot hands its panels: plain data and two callbacks (no framework type: this is a contract). */
export interface TunnelProgramSlotProps {
  /**
   * Told ONCE, carrying nothing, when the program is on the machine by a press made in THIS panel: the card then tries the tunnel again,
   * as if the person had asked for it. Never told for an install somebody else pressed. The panel works until this is settled; it never
   * rejects.
   */
  readonly onInstalled: () => Promise<void>;
  /** Told where the panel stands, each time that changes. */
  readonly onState: (state: TunnelProgramPanelState) => void;
}

/** A narrowing for the panels: the props are untyped at the shell, so the panel checks what it reads. */
export function isTunnelProgramSlotProps(props: unknown): props is TunnelProgramSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const { onInstalled, onState } = props as Record<string, unknown>;
  return typeof onInstalled === 'function' && typeof onState === 'function';
}
