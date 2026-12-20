/** A ferret on another machine, from the daemon's side (FT-24 part a). */
export { createHostBus, type ControlOutcome, type HostBus, type HostBusDeps, type HostPeer } from './host-bus.ts';
export { chainMarks, linkMark, type LinkMarkPorts, type Marks } from './link-mark.ts';
export { unbuiltNeighbours, type Neighbours } from './neighbours.ts';
export {
  createRemoteFerrets,
  kindOfHost,
  type RemoteDeps,
  type RemoteFerrets,
  type RemoteOutcome,
} from './remote.ts';
