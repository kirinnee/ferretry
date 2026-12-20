/** A ferret on another machine, from the daemon's side (FT-24). */
export { createHostBus, type ControlOutcome, type HostBus, type HostPeer } from './host-bus.ts';
export { chainMarks, linkMark } from './link-mark.ts';
export { unbuiltNeighbours } from './neighbours.ts';
export { createRemoteFerrets, kindOfHost, type RemoteFerrets, type RemoteOutcome } from './remote.ts';
export { type BoundRemote, resumeOnMachine, startOnMachine, stopOnMachine } from './machine-acts.ts';
export { createMachineFerrets, type MachineFerrets, type MachineSeat } from './machine-ferrets.ts';
export { settleUnknownHosts } from './known-hosts.ts';
