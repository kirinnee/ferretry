#!/usr/bin/env bun
// One paired device for the update test, built from the REAL app session code of a chosen tree.
//   device.ts pair  <old|new1|new2>        pair a new device (key saved to $UT_ROOT/device/key.json, as a browser keeps its key)
//   device.ts check <old|new1|new2>        open a session with the saved key and read health + the ferret list + one chat
// The app tree's modules are imported by path, so "the app of release X" talks to "the daemon of release Y".
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { U, HOME, URL, TREES, call, sha8, say, type TreeKey } from './lib.ts';

const [cmd, which] = process.argv.slice(2);
const tree = TREES[(which ?? 'new2') as TreeKey];
const imp = async (path: string): Promise<any> => await import(join(tree, 'packages/app/src', path));

const { WebCryptoRelayCrypto } = await imp('session/webcrypto.ts');
const { connector, pairOverDirect } = await imp('connect/connector.ts');
const { directDial } = await imp('session/direct-dial.ts');
const { toBase64Url } = await imp('session/wire/index.ts');

const crypto_ = new WebCryptoRelayCrypto(globalThis.crypto.subtle);
const dial = (url: string): any => new WebSocket(url);
const direct = (target: { address: string; daemon: string }): any =>
  directDial({ address: target.address, daemonId: target.daemon, openSocket: dial, after: (ms: number, fn: () => void) => void setTimeout(fn, ms) });
const keyFile = join(U, 'device', 'key.json');
const b64 = (bytes: ArrayBuffer | Uint8Array): string => Buffer.from(bytes as ArrayBuffer).toString('base64');
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));

async function pair(): Promise<void> {
  const mint = await call('POST', '/v1/pair/code', { grants: 'full' });
  if (mint.status !== 200 && mint.status !== 201 || typeof mint.json?.code !== 'string') throw new Error(`mint answered ${mint.status}: ${mint.text.replace(/"code":"[^"]*"/u, '"code":"<hidden>"').slice(0, 300)}`);
  const daemonId = String(mint.json.daemonId);
  // The device key is generated EXTRACTABLE here only so it can be kept in a file across runs (a browser keeps its own in IndexedDB).
  const pairKey = await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey('spki', pairKey.publicKey));
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pairKey.privateKey));
  const handle = crypto_.deviceKeyHandle(pairKey.privateKey);
  const outcome = await pairOverDirect(crypto_, direct)({
    address: URL,
    daemonId,
    code: mint.json.code,
    key: { deviceName: 'update-test device', publicKey: toBase64Url(spki), key: handle, save: async () => {} },
  });
  const deviceId = (outcome.response as { deviceId?: string }).deviceId;
  if (typeof deviceId !== 'string') throw new Error('the pairing answer named no device');
  mkdirSync(join(U, 'device'), { recursive: true });
  writeFileSync(keyFile, JSON.stringify({ deviceId, daemonId, pkcs8: b64(pkcs8) }), { mode: 0o600 });
  say(`PAIRED device ${deviceId} with daemon ${daemonId.slice(0, 18)}... using the app of ${which}`);
}

async function check(): Promise<void> {
  const saved = JSON.parse(readFileSync(keyFile, 'utf8')) as { deviceId: string; daemonId: string; pkcs8: string };
  const key = await globalThis.crypto.subtle.importKey('pkcs8', unb64(saved.pkcs8), { name: 'Ed25519' }, false, ['sign']);
  const handle = crypto_.deviceKeyHandle(key);
  const claims = {
    claim: async () => ({ deviceId: saved.deviceId, key: handle, appSession: toBase64Url(crypto_.randomBytes(16)) }),
    pairingKey: async () => {
      throw new Error('already paired');
    },
    forget: async () => {},
  };
  const connect = connector({ crypto: crypto_, claims, carriers: [], direct });
  const paired = { daemon: saved.daemonId, machine: 'ut', deviceId: saved.deviceId, address: URL, pairedOver: 'direct' };
  const transport = await connect(paired);
  if (transport === undefined) throw new Error('no transport: the session did not open');
  const show = async (label: string, path: string): Promise<any> => {
    const r = await transport.request({ method: 'GET', path });
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? r);
    say(`DEVICE ${label} ${path} -> status ${r.status ?? '?'} body#${sha8(body)} ${body.length}B`);
    return r;
  };
  try {
    await show('health', '/v1/health');
    const list = await show('ferrets', '/v1/ferrets');
    const body = typeof list.body === 'string' ? JSON.parse(list.body) : list.body;
    const id = ((body?.ferrets ?? body ?? []) as { id: string }[])[0]?.id;
    if (id !== undefined) await show('one ferret', `/v1/ferrets/${id}`);
    const devices = await call('GET', '/v1/pair/devices');
    say(`DEVICE the daemon lists ${JSON.stringify((devices.json?.devices ?? devices.json ?? []).map?.((d: { id?: string; deviceId?: string }) => d.deviceId ?? d.id))}`);
    say('DEVICE-CHECK-DONE');
  } finally {
    (transport as { close?: () => void }).close?.();
  }
  void HOME;
}

try {
  if (cmd === 'pair') await pair();
  else if (cmd === 'check') await check();
  else throw new Error('usage: device.ts pair|check <tree>');
  process.exit(0);
} catch (error) {
  console.log(`DEVICE-FAIL ${cmd} (${which}): ${(error as Error).message.slice(0, 500)}`);
  process.exit(1);
}
