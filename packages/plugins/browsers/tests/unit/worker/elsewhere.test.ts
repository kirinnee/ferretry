import { describe, expect, test } from 'bun:test';
import { refusedElsewhere, WORKER_METHODS } from '../../../daemon/worker/elsewhere.ts';
import { BROWSER_INPUT_WORKER_METHODS } from '../../../daemon/target/lib/contracts.ts';

/** WHAT THE BROWSER PROGRAM DOES ON A COMPUTER THAT IS NOT THE DAEMON'S: the one table, every request by name. */
const WEB = 'https://wiki.office.example/';

describe('the one table', () => {
  test('every request the worker takes stands here by name: a new one is red until somebody decides', () => {
    const refused = WORKER_METHODS.filter(method => refusedElsewhere(method, {}, WEB) !== undefined);
    const allowed: readonly string[] = WORKER_METHODS.filter(method => refusedElsewhere(method, {}, WEB) === undefined);
    expect(refused).toEqual(['upload', 'download', 'pdf']);
    const named: readonly string[] = [
      ...['ackFrame', 'back', 'click', 'clipboardClear', 'clipboardRead', 'close', 'closePage', 'copyRead'],
      ...['dispatchInput', 'evaluate', 'forward', 'lifecycle', 'location', 'navigate', 'newPage', 'pointer', 'read'],
      ...['reload', 'resize', 'screencastPace', 'screenshot', 'startScreencast', 'stopScreencast', 'type'],
      ...Object.values(BROWSER_INPUT_WORKER_METHODS),
    ];
    expect([...allowed].sort()).toEqual([...named].sort());
  });

  test('a request that is not in it is refused, an object’s own words among them', () => {
    for (const method of ['readFile', 'constructor', 'toString', '__proto__', ''])
      expect(refusedElsewhere(method, {})).toBe('The browser program on that computer does not do this.');
  });

  test('files: what is named does not matter', () => {
    expect(refusedElsewhere('upload', { paths: ['/home/guest/.ssh/id_ed25519'] }, WEB)).toContain('uploads are not');
  });
});

describe('the address a request names', () => {
  test.each(['navigate', 'newPage'])('%s: the web, an empty page, or none', method => {
    for (const url of [undefined, '', 'about:blank', 'http://10.0.0.7:8080/x', WEB, 'HTTPS://WIKI.office.example'])
      expect(refusedElsewhere(method, { url })).toBeUndefined();
    for (const url of [
      'file:///etc/passwd',
      ' FILE:///etc/passwd',
      'view-source:https://wiki.office.example/',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'about:version',
      'javascript:alert(1)',
      'data:text/html,hi',
      'blob:https://wiki.office.example/1',
      'wiki.office.example',
      7,
      {},
    ])
      expect(refusedElsewhere(method, { url })).toBe(
        'A browser on another computer opens web addresses only (http or https).',
      );
  });
});

describe('the page a request is for', () => {
  test('what a page makes by itself stays usable: the empty popup of a sign-in, blob and data, a page that did not load', () => {
    for (const at of [
      WEB,
      'about:blank',
      'about:srcdoc',
      'blob:https://wiki.office.example/1',
      'data:text/html,hi',
      'chrome-error://chromewebdata/',
      'chrome://newtab/',
      'chrome://new-tab-page/',
    ])
      for (const method of WORKER_METHODS.filter(each => !['upload', 'download', 'pdf'].includes(each)))
        expect(refusedElsewhere(method, {}, at)).toBeUndefined();
  });

  test('a page that shows a file or Chrome itself: nothing is read from it or done on it, only left', () => {
    for (const at of ['file:///home/guest/notes.txt', 'chrome://version/', 'chrome://newtab.evil/', 'not an address'])
      expect(WORKER_METHODS.filter(method => refusedElsewhere(method, {}, at) === undefined).sort()).toEqual([
        'ackFrame',
        'back',
        'close',
        'closePage',
        'location',
        'navigate',
        'newPage',
        'resize',
        'screencastPace',
        'stopScreencast',
      ]);
  });
});
