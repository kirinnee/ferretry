import { createHash } from 'node:crypto';

/** The SHA-256 (hex) of a wrapper credential: all a wrapper, the daemon's grant ledger and the grant file ever hold of it. */
export const credentialDigest = (credential: string): string => createHash('sha256').update(credential).digest('hex');

/** The SHA-256 (hex) of a server's address: how a stored grant names the server it was for, without keeping the address. */
export const upstreamDigest = (url: string): string => createHash('sha256').update(url).digest('hex');
