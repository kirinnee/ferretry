// THROWAWAY walk page driver (branch test/shona-ag-arm-1225): real Chrome for ARM, the hosted live app, a local daemon on 127.0.0.1:24117.
import { createRequire } from 'node:module';
const require = createRequire(process.env.PW + '/');
const { chromium } = require('playwright-core');
const OUT = process.env.OUT; const LINK = process.env.LINK; const t0 = Date.now();
const clock = () => new Date().toISOString().slice(11, 23); const el = () => '+' + ((Date.now() - t0) / 1000).toFixed(1) + 's';
const say = s => console.log(`${el()} ${clock()} ${s}`);
const one = x => x.replace(/#v1[^\s|]*/g, '#HIDDEN').replace(/\n+/g, ' | ');
const browser = await chromium.launch({ args: ['--no-sandbox', '--host-resolver-rules=MAP *.workers.dev 127.0.0.1:9, MAP *.trycloudflare.com 127.0.0.1:9'] });
say('browser ' + browser.version());
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['local-network-access'], serviceWorkers: 'block' });
const p = await ctx.newPage();
const cd = await ctx.newCDPSession(p); await cd.send('WebAuthn.enable'); await cd.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const T = async () => await p.evaluate(() => document.body.innerText.replace(/\n{2,}/g, '\n'));
const shot = async n => { await p.screenshot({ path: `${OUT}/${n}.jpg`, type: 'jpeg', quality: 72 }); };
const go = async (n, w = 2500) => { await p.getByRole('button', { name: n, exact: true }).first().click({ timeout: 20000 }); await p.waitForTimeout(w); };
try {
  await p.goto(LINK, { waitUntil: 'commit' }); await p.waitForTimeout(4000);
  await go('Connect', 2500);
  for (let i = 0; i < 40; i++) { if (await p.getByRole('button', { name: 'Add a passkey now', exact: true }).count()) break; await p.waitForTimeout(1000); }
  await go('Add a passkey now', 2500); await go('Unlock this device', 4000);
  say('after unlock: ' + one(await T()).slice(0, 160));
  await p.getByRole('button', { name: /^Advanced/ }).first().click(); await p.waitForTimeout(500);
  let prev = '';
  for (let i = 0; i < 300; i++) { const t = one(await T()); const a = /Google Antigravity \|? ?([^|]*)\|([^|]*)\|/.exec(t); const s = a ? (a[1] + '|' + a[2]).trim().slice(0, 120) : '(no row)'; if (s !== prev) { say('Antigravity row: ' + s); prev = s; } if (a && /Downloads|Install it yourself|Installed/.test(s)) break; await p.waitForTimeout(100); }
  await shot('arm-list-before');
  await p.getByText('Google Antigravity', { exact: true }).first().click(); await p.waitForTimeout(400);
  say('ticked: ' + await p.evaluate(() => [...document.querySelectorAll('input[type=checkbox]')].map(e => (e.closest('label')?.innerText || '?').split('\n')[0].slice(0, 24) + '=' + e.checked).filter(x => /true/.test(x)).join(', ')));
  const tn = Date.now(); await go('Next', 100); say('NEXT pressed');
  let last = '';
  for (let i = 0; Date.now() - tn < 240000; i++) { const t = one(await T()).replace(/^.*?(Which AI tools|Sign in to)/, '$1').replace(/Which AI tools should your ferrets use\? \| More tools.*$/, '[list]').slice(0, 330); if (t !== last) { say('+' + ((Date.now() - tn) / 1000).toFixed(1) + 's :: ' + t); last = t; if (/Installing|Download/.test(t)) await shot('arm-installing'); } if (/Sign in to your AI tools|could not be installed/.test(t)) break; await p.waitForTimeout(400); }
  await p.waitForTimeout(1500); await shot('arm-card');
  say('CARD: ' + one(await T()).replace(/^.*?(Sign in to|Which AI)/, '$1').slice(0, 900));
  say('BUTTONS ' + await p.evaluate(() => [...document.querySelectorAll('button,a,input')].filter(e => e.offsetParent !== null).map(e => e.tagName.toLowerCase() + ': ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 50)).join(' | ')));
} catch (e) { say('STOP ' + String(e).slice(0, 500)); try { say('PAGE ' + one(await T()).slice(0, 500)); await shot('arm-stop'); } catch {} }
await browser.close();
