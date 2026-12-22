/** Standard OpenSSH agent framing, ADD_ID_CONSTRAINED and restrict-destination-v00@openssh.com.
 * The daemon serializes a key only for its already authenticated agent connection. No signing code lives here.
 * Wire reference: openssh-portable/PROTOCOL.agent and authfd.c (encode_dest_constraint).
 */
import { createPrivateKey } from 'node:crypto';
import type { HostKey } from '../../../contract/routes/index.ts';

export interface AgentRestriction {
  readonly user: string;
  readonly host: string;
  readonly hostKeys: readonly HostKey[];
  readonly lifetimeSeconds: number;
}

export const uint32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
};
export const wireString = (value: string | Uint8Array): Buffer => {
  const bytes = Buffer.from(value);
  return Buffer.concat([uint32(bytes.length), bytes]);
};

class Reader {
  at = 0;
  constructor(readonly bytes: Buffer) {}
  number(): number {
    if (this.at + 4 > this.bytes.length) throw new Error('Invalid SSH key encoding');
    const n = this.bytes.readUInt32BE(this.at);
    this.at += 4;
    return n;
  }
  string(): Buffer {
    const length = this.number();
    if (length > this.bytes.length - this.at) throw new Error('Invalid SSH key encoding');
    const out = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return out;
  }
}

const mpint = (value: Buffer): Buffer =>
  wireString(value[0] !== undefined && value[0] >= 128 ? Buffer.concat([Buffer.from([0]), value]) : value);

/** The three NIST curve names shared by JWK and the OpenSSH wire; unknown curves have no encoding here. */
export const sshCurveOf = (curve: string | undefined): string | undefined =>
  curve === 'P-256' ? 'nistp256' : curve === 'P-384' ? 'nistp384' : curve === 'P-521' ? 'nistp521' : undefined;

/** Key serialization only: OpenSSH's unencrypted private record or the platform crypto library's PEM decoder. */
function identity(privateKey: string): Buffer {
  if (privateKey.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----')) {
    const decoded = Buffer.from(privateKey.replace(/-----[^\n]+-----|\s/gu, ''), 'base64');
    const magic = Buffer.from('openssh-key-v1\0');
    if (!decoded.subarray(0, magic.length).equals(magic)) throw new Error('Invalid SSH key encoding');
    const file = new Reader(decoded);
    file.at = magic.length;
    if (
      file.string().toString() !== 'none' ||
      file.string().toString() !== 'none' ||
      file.string().length !== 0 ||
      file.number() !== 1
    )
      throw new Error('Only one unencrypted SSH key can be loaded');
    file.string(); // Public half; the key service already compared this with ssh-keygen's output.
    const section = new Reader(file.string());
    const check = section.number();
    if (check !== section.number()) throw new Error('Invalid SSH key check bytes');
    const start = section.at;
    const kind = section.string().toString();
    const fields =
      kind === 'ssh-ed25519' ? 2 : kind === 'ssh-rsa' ? 6 : /^ecdsa-sha2-nistp(?:256|384|521)$/u.test(kind) ? 3 : 0;
    if (fields === 0) throw new Error('This SSH key type cannot be loaded with destination constraints');
    for (let i = 0; i < fields; i++) section.string();
    const end = section.at;
    section.string(); // Discard the comment. Never copy arbitrary private-file text to logs or the agent's label.
    return Buffer.from(section.bytes.subarray(start, end));
  }
  const jwk = createPrivateKey(privateKey).export({ format: 'jwk' });
  const part = (name: 'n' | 'e' | 'd' | 'qi' | 'p' | 'q' | 'x' | 'y'): Buffer => {
    // The crypto library guarantees these private JWK fields for the recognized key types below.
    return Buffer.from(jwk[name] as string, 'base64url');
  };
  if (jwk.kty === 'RSA')
    return Buffer.concat([
      wireString('ssh-rsa'),
      ...(['n', 'e', 'd', 'qi', 'p', 'q'] as const).map(name => mpint(part(name))),
    ]);
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    const pub = part('x');
    return Buffer.concat([wireString('ssh-ed25519'), wireString(pub), wireString(Buffer.concat([part('d'), pub]))]);
  }
  if (jwk.kty === 'EC') {
    const curve = sshCurveOf(jwk.crv);
    if (curve !== undefined)
      return Buffer.concat([
        wireString(`ecdsa-sha2-${curve}`),
        wireString(curve),
        wireString(Buffer.concat([Buffer.from([4]), part('x'), part('y')])),
        mpint(part('d')),
      ]);
  }
  throw new Error('This SSH key type cannot be loaded with destination constraints');
}

/** A failed extension is never retried without constraints. OpenSSH <8.9 therefore receives no usable identity. */
export function constrainedIdentity(privateKey: string, restriction: AgentRestriction): Buffer {
  const lifetime = restriction.lifetimeSeconds;
  if (restriction.hostKeys.length === 0 || !Number.isInteger(lifetime) || lifetime < 1 || lifetime > 28_800)
    throw new Error('The SSH grant is not live or has no pinned host key');
  const from = wireString(Buffer.concat([wireString(''), wireString(''), wireString('')]));
  const to = wireString(
    Buffer.concat([
      wireString(restriction.user),
      wireString(restriction.host),
      wireString(''),
      ...restriction.hostKeys.map(key => Buffer.concat([wireString(Buffer.from(key.key, 'base64')), Buffer.from([0])])),
    ]),
  );
  const destinations = wireString(wireString(Buffer.concat([from, to, wireString('')])));
  const body = Buffer.concat([
    Buffer.from([25]),
    identity(privateKey),
    wireString('ferretry-grant'),
    Buffer.from([1]),
    uint32(lifetime),
    Buffer.from([255]),
    wireString('restrict-destination-v00@openssh.com'),
    destinations,
  ]);
  return Buffer.concat([uint32(body.length), body]);
}
