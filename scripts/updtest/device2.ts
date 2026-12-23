#!/usr/bin/env bun
// One paired device WITH a software passkey authenticator, built from the REAL app session code of a chosen tree (task F13783, fy5 -> fy rehearsal).
//   device2.ts pair <tree>                    pair a new device (key in $UT_ROOT/device/key.json)
//   device2.ts probe <tree>                   open a session with the saved key; print what the machine says to it (health, ferrets, passkey status, unlock options, registration options)
//   device2.ts register <tree> [origin]       make a passkey (ES256, attestation none) at `origin` (default: the rp the machine names), send it
//   device2.ts unlock <tree> [origin]         unlock with the saved passkey at `origin`, then read the ferrets
// The passkey is made-up (a fresh key in this script), never anything real. The app's modules are imported by path.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { U, URL, TREES, call, sha8, say, type TreeKey } from './lib.ts';

const [cmd, which, originArg] = process.argv.slice(2);
const APP_ORIGIN = process.env.UT_APP_ORIGIN ?? 'https://ferretry.pages.dev';
const CLAIM = originArg ?? APP_ORIGIN;
const tree = TREES[(which ?? 'fin-base') as TreeKey];
const imp = async (path: string): Promise<any> => await import(join(tree, 'packages/app/src', path));
const { WebCryptoRelayCrypto } = await imp('session/webcrypto.ts');
const { connector, pairOverDirect } = await imp('connect/connector.ts');
const { directDial } = await imp('session/direct-dial.ts');
const { toBase64Url } = await imp('session/wire/index.ts');
const crypto_ = new WebCryptoRelayCrypto(globalThis.crypto.subtle);
const direct = (target: { address: string; daemon: string }): any =>
  directDial({ address: target.address, daemonId: target.daemon, openSocket: (url: string) => new WebSocket(url), after: (ms: number, fn: () => void) => void setTimeout(fn, ms) });
const keyFile = join(U, 'device', 'key.json');
const passkeyFile = join(U, 'device', 'passkey.json');
const b64 = (bytes: ArrayBuffer | Uint8Array): string => Buffer.from(bytes as ArrayBuffer).toString('base64');
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));
const u64 = (bytes: Uint8Array | Buffer): string => Buffer.from(bytes).toString('base64url');
const fromU64 = (text: string): Buffer => Buffer.from(text, 'base64url');
const sh = (data: Buffer | string): Buffer => createHash('sha256').update(data).digest();
const words = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value ?? null)).replace(/\s+/g, ' ').slice(0, 420);

async function pair(): Promise<void> {
  const mint = await call('POST', '/v1/pair/code', { grants: 'full', ...(process.env.UT_FORM ? { form: process.env.UT_FORM } : {}) });
  if ((mint.status !== 200 && mint.status !== 201) || typeof mint.json?.code !== 'string') throw new Error(`mint answered ${mint.status}: ${mint.text.replace(/"code":"[^"]*"/u, '"code":"<hidden>"').slice(0, 300)}`);
  const daemonId = String(mint.json.daemonId);
  const pairKey = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', pairKey.publicKey));
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pairKey.privateKey));
  const handle = crypto_.deviceKeyHandle(pairKey.privateKey);
  const outcome = await pairOverDirect(crypto_, direct)({ address: URL, daemonId, code: mint.json.code, key: { deviceName: 'rehearsal phone', publicKey: toBase64Url(spki), key: handle, save: async () => {} } });
  const deviceId = (outcome.response as { deviceId?: string }).deviceId;
  if (typeof deviceId !== 'string') throw new Error('the pairing answer named no device');
  mkdirSync(join(U, 'device'), { recursive: true });
  writeFileSync(keyFile, JSON.stringify({ deviceId, daemonId, pkcs8: b64(pkcs8), pairedAt: Date.now() }), { mode: 0o600 });
  say(`PAIRED device ${deviceId} with daemon ${daemonId.slice(0, 18)}... at ${new Date().toISOString().slice(11, 19)}Z; the code answered: ${words(Object.keys(outcome.response ?? {}))}`);
}

interface Transport { request(r: { method: string; path: string; body?: unknown }): Promise<{ status?: number; body?: unknown }>; close?: () => void }
async function open(): Promise<Transport> {
  const saved = JSON.parse(readFileSync(keyFile, 'utf8')) as { deviceId: string; daemonId: string; pkcs8: string };
  const key = await globalThis.crypto.subtle.importKey('pkcs8', unb64(saved.pkcs8), { name: 'Ed25519' }, false, ['sign']);
  const handle = crypto_.deviceKeyHandle(key);
  const claims = { claim: async () => ({ deviceId: saved.deviceId, key: handle, appSession: toBase64Url(crypto_.randomBytes(16)) }), pairingKey: async () => { throw new Error('already paired'); }, forget: async () => {} };
  const connect = connector({ crypto: crypto_, claims, carriers: [], direct });
  const paired = { daemon: saved.daemonId, machine: 'ut', deviceId: saved.deviceId, address: URL, pairedOver: 'direct' };
  const transport = await connect(paired);
  if (transport === undefined) throw new Error('no transport: the session did not open');
  return transport as unknown as Transport;
}
const show = async (t: Transport, label: string, method: string, path: string, body?: unknown): Promise<any> => {
  const r = await t.request({ method, path, ...(body === undefined ? {} : { body }) });
  const parsed = typeof r.body === 'string' ? (() => { try { return JSON.parse(r.body as string); } catch { return r.body; } })() : r.body;
  say(`DEVICE ${label}: ${method} ${path} -> HTTP ${r.status ?? '?'} ${words(parsed)}`);
  return { status: r.status, body: parsed };
};

// ---- the software authenticator (ES256, attestation "none")
const cbor = {
  bytes: (b: Buffer): Buffer => (b.length < 24 ? Buffer.concat([Buffer.from([0x40 + b.length]), b]) : b.length < 256 ? Buffer.concat([Buffer.from([0x58, b.length]), b]) : Buffer.concat([Buffer.from([0x59, b.length >> 8, b.length & 255]), b])),
  text: (s: string): Buffer => Buffer.concat([Buffer.from([0x60 + s.length]), Buffer.from(s)]),
};
function createCredential(rpId: string, challenge: string, origin: string, counter = 0): { wire: Record<string, string>; saved: Record<string, unknown> } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const x = fromU64(jwk.x); const y = fromU64(jwk.y);
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, Buffer.from([0x22, 0x58, 0x20]), y]);
  const credentialId = randomBytes(16);
  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(counter);
  const authData = Buffer.concat([sh(rpId), Buffer.from([0x45]), cnt, Buffer.alloc(16), Buffer.from([0, credentialId.length]), credentialId, cose]);
  const attestation = Buffer.concat([Buffer.from([0xa3]), cbor.text('fmt'), cbor.text('none'), cbor.text('attStmt'), Buffer.from([0xa0]), cbor.text('authData'), cbor.bytes(authData)]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }));
  return {
    wire: { credentialId: u64(credentialId), clientDataJSON: u64(clientDataJSON), attestationObject: u64(attestation) },
    saved: { credentialId: u64(credentialId), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }), rpId, origin, counter },
  };
}
function assertion(saved: { credentialId: string; privateKey: string; counter: number }, rpId: string, challenge: string, origin: string): Record<string, string> {
  saved.counter += 1;
  const cnt = Buffer.alloc(4); cnt.writeUInt32BE(saved.counter);
  const authenticatorData = Buffer.concat([sh(rpId), Buffer.from([0x05]), cnt]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
  const signature = sign('sha256', Buffer.concat([authenticatorData, sh(clientDataJSON)]), saved.privateKey);
  return { credentialId: saved.credentialId, clientDataJSON: u64(clientDataJSON), authenticatorData: u64(authenticatorData), signature: u64(signature) };
}

async function probe(): Promise<void> {
  const t = await open();
  try {
    const h = await show(t, 'health', 'GET', '/v1/health');
    say(`DEVICE the machine says testInstance=${JSON.stringify((h.body as { testInstance?: unknown })?.testInstance ?? null)} version=${JSON.stringify((h.body as { version?: unknown })?.version ?? null)}`);
    await show(t, 'ferrets', 'GET', '/v1/ferrets');
    await show(t, 'passkeys', 'GET', '/v1/passkeys');
    await show(t, 'unlock options', 'POST', '/v1/unlock/options', { origin: CLAIM });
    await show(t, 'registration options', 'POST', '/v1/passkeys/options', { origin: CLAIM });
    say('DEVICE-PROBE-DONE');
  } finally { t.close?.(); }
}

async function act(): Promise<void> {
  const t = await open();
  try {
    await show(t, 'a settings change (the same the Settings screen makes)', 'PATCH', '/v1/security', { unlockValidityHours: 7 });
    await show(t, 'open a terminal (needs a passkey)', 'POST', '/v1/terminals', { name: 'x' });
    say('DEVICE-ACT-DONE');
  } finally { t.close?.(); }
}

async function register(): Promise<void> {
  const t = await open();
  try {
    const o = await show(t, 'registration options', 'POST', '/v1/passkeys/options', { origin: CLAIM });
    const opts = o.body as { challenge?: string; rp?: { id: string }; confirm?: unknown };
    if (o.status !== 200 || typeof opts?.challenge !== 'string' || typeof opts.rp?.id !== 'string') { say('DEVICE-REGISTER-REFUSED at the options step'); return; }
    const origin = CLAIM;
    const made = createCredential(opts.rp.id, opts.challenge, origin);
    const r = await show(t, `register (passkey made at ${origin}, rp ${opts.rp.id})`, 'POST', '/v1/passkeys', made.wire);
    if (r.status !== undefined && r.status < 300) { mkdirSync(join(U, 'device'), { recursive: true }); writeFileSync(passkeyFile, JSON.stringify(made.saved), { mode: 0o600 }); say('DEVICE-REGISTERED'); } else say('DEVICE-REGISTER-REFUSED');
  } finally { t.close?.(); }
}

async function unlock(): Promise<void> {
  const t = await open();
  try {
    if (!existsSync(passkeyFile)) throw new Error('no saved passkey');
    const saved = JSON.parse(readFileSync(passkeyFile, 'utf8')) as { credentialId: string; privateKey: string; counter: number; rpId: string; origin: string };
    const o = await show(t, 'unlock options', 'POST', '/v1/unlock/options', { origin: CLAIM });
    const opts = o.body as { challenge?: string; rpId?: string; allowCredentials?: { id: string }[] };
    if (o.status !== 200 || typeof opts?.challenge !== 'string') { say('DEVICE-UNLOCK-REFUSED at the options step'); return; }
    const origin = originArg ?? saved.origin;
    const a = assertion(saved, opts.rpId ?? saved.rpId, opts.challenge, origin);
    writeFileSync(passkeyFile, JSON.stringify(saved), { mode: 0o600 });
    const r = await show(t, `unlock (assertion with the passkey made at ${saved.origin}, claiming origin ${origin})`, 'POST', '/v1/unlock', a);
    await show(t, 'ferrets after the unlock', 'GET', '/v1/ferrets');
    say(r.status !== undefined && r.status < 300 ? 'DEVICE-UNLOCKED' : 'DEVICE-UNLOCK-REFUSED');
  } finally { t.close?.(); }
}

try {
  if (cmd === 'pair') await pair();
  else if (cmd === 'probe') await probe();
  else if (cmd === 'act') await act();
  else if (cmd === 'register') await register();
  else if (cmd === 'unlock') await unlock();
  else throw new Error('usage: device2.ts pair|probe|register|unlock <tree> [origin]');
  void sha8; void createPublicKey;
  process.exit(0);
} catch (error) {
  console.log(`DEVICE-FAIL ${cmd}: ${(error as Error).message.slice(0, 500)}`);
  process.exit(1);
}
