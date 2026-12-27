import { PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { TUNNEL_PROGRAM_SLOT } from '../../../contract/index.ts';

/** The press that installs the tunnel's program (Onboarding's panel, in `connections.tunnel-program`); nothing where none is placed. */
export function TunnelProgram({ daemon, onInstalled }: { readonly daemon: string; readonly onInstalled: () => void }) {
  if (!useSlotHasUsablePanels(daemon, TUNNEL_PROGRAM_SLOT)) return null;
  return <PanelSlot daemon={daemon} slot={TUNNEL_PROGRAM_SLOT} props={{ onInstalled }} />;
}
