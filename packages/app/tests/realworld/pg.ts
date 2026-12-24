/** The walker's hands: `bun pg.ts <cdp port> <verb> ...` drives the page the rig paired. Verbs: url | open <path-or-url> | text | click <words> | type <words> | press <key> | shot <file> | width <px>. */
import { chromium } from 'playwright-core';

const [port, verb, ...rest] = process.argv.slice(2);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const page = browser.contexts()[0]?.pages()[0];
if (page === undefined) throw new Error('no page');
const arg = rest.join(' ');
if (verb === 'url') console.log(page.url());
else if (verb === 'open') await page.goto(arg.startsWith('http') ? arg : `${new URL(page.url()).origin}${arg}`);
else if (verb === 'text') console.log((await page.locator('body').innerText()).slice(0, 6000));
else if (verb === 'click') await page.getByText(arg, { exact: false }).first().click({ timeout: 15_000 });
else if (verb === 'type') await page.keyboard.type(arg);
else if (verb === 'press') await page.keyboard.press(arg);
else if (verb === 'shot') await page.screenshot({ type: 'jpeg', quality: 78, path: arg });
else if (verb === 'width') await page.setViewportSize({ width: Number(arg), height: Number(arg) < 800 ? 844 : 900 });
else throw new Error(`unknown verb ${String(verb)}`);
await browser.close();
