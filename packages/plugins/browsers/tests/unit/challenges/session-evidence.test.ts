import { it } from 'bun:test';
import { Window } from 'happy-dom';
import should from 'should';
import { loginEvidenceSource, recogniseLogin } from '../../../daemon/challenges/recognise.ts';

/** Read the actual isolated-world source over fixture markup; no live account or site. */
function accounts(html: string): readonly number[] | undefined {
  const window = new Window({ url: 'https://site.example/home' });
  try {
    window.document.body.innerHTML = html;
    for (const element of window.document.querySelectorAll('*'))
      element.getBoundingClientRect = () => new window.DOMRect(0, 0, 10, 10);
    const run = new Function('document', 'location', 'getComputedStyle', `return (${loginEvidenceSource(['octo'])})()`);
    return recogniseLogin(run(window.document, window.location, window.getComputedStyle.bind(window)))?.accounts;
  } finally {
    void window.happyDOM.close();
  }
}

const session = (identity: string) =>
  `<nav aria-label="Account"><p>Signed in as <span>${identity}</span></p><a href="/logout">Sign out</a></nav>`;

it('reads the identity explicitly stated by the active account session controls', () => {
  should(accounts(session('octo'))).eql([0]);
});

it('does not borrow an account name from public page content or another session', () => {
  for (const publicName of ['<p>octo</p>', '<article><p>Signed in as <span>octo</span></p></article>'])
    should(accounts(`${publicName}${session('other-person')}`)).eql([]);
});

it('does not treat a username beside a sign-out control as authenticated identity', () => {
  should(accounts('<nav aria-label="Account"><span>octo</span><a href="/logout">Sign out</a></nav>')).eql([]);
  should(accounts('<p>octo</p><a href="/logout">Sign out</a>')).eql([]);
});

it('leaves multiple account sessions and editable identity statements ambiguous', () => {
  should(accounts(`${session('octo')}${session('other-person')}`)).eql([]);
  should(
    accounts(
      '<nav aria-label="Account"><p contenteditable="true">Signed in as octo</p><a href="/logout">Sign out</a></nav>',
    ),
  ).eql([]);
});

it('refuses conflicting identities in named session areas even with one shared sign-out', () => {
  for (const area of ['nav', 'div role="region"', 'div role="menu"', 'div role="navigation"']) {
    const tag = area.split(' ')[0];
    should(accounts(`${session('octo')}<${area} aria-label="Session"><p>Signed in as other-person</p></${tag}>`)).eql(
      [],
    );
  }
  should(accounts(`${session('octo')}<nav aria-label="Account"><p>Signed in as octo</p></nav>`)).eql([]);
});

for (const area of [
  'section',
  'nav',
  'header',
  'aside',
  'form',
  'div role="region"',
  'div role="navigation"',
  'div role="menu"',
])
  for (const naming of ['aria-label="Session"', 'aria-labelledby="session-title session-kind"'])
    it(`refuses a conflicting identity in a native or explicit ${area} with ${naming}`, () => {
      const tag = area.split(' ')[0];
      const title = '<h2 id="session-title">User</h2><span id="session-kind">account</span>';
      should(accounts(`${session('octo')}${title}<${area} ${naming}><p>Signed in as other-person</p></${tag}>`)).eql(
        [],
      );
    });

it('uses aria-labelledby before aria-label and refuses unresolved accessible names', () => {
  should(
    accounts(
      `${session('octo')}<h2 id="title">Session</h2><section aria-label="Help" aria-labelledby="title"><p>Signed in as other-person</p></section>`,
    ),
  ).eql([]);
  should(
    accounts(
      '<nav aria-label="Account" aria-labelledby="missing"><p>Signed in as octo</p><a href="/logout">Sign out</a></nav>',
    ),
  ).eql([]);
});

it('keeps editable and unrelated form text outside identity proof', () => {
  for (const extra of [
    '<form aria-label="Session"><p contenteditable="true">Signed in as other-person</p></form>',
    '<form aria-label="Help"><p>Signed in as other-person</p></form>',
    '<nav aria-label="Session"><form><p>Signed in as other-person</p></form></nav>',
  ])
    should(accounts(`${session('octo')}${extra}`)).eql([0]);
});

it('keeps unrelated, hidden and editable statements outside conflicting session evidence', () => {
  for (const extra of [
    '<article><p>Signed in as other-person</p></article>',
    '<nav aria-label="Help"><p>Signed in as other-person</p></nav>',
    '<nav aria-label="Account" style="display:none"><p>Signed in as other-person</p></nav>',
    '<nav aria-label="Session"><p contenteditable="true">Signed in as other-person</p></nav>',
  ])
    should(accounts(`${session('octo')}${extra}`)).eql([0]);
});

for (const [kind, references] of [
  ['valid', 'session-title'],
  ['partly valid', 'missing session-title'],
  ['all missing', 'missing another-missing'],
  ['empty', ''],
] as const)
  for (const labelled of [false, true]) {
    const naming = `aria-labelledby="${references}" ${labelled ? 'aria-label="Session"' : ''}`;
    const title = '<h2 id="session-title">Session</h2>';
    const resolved = kind === 'valid' || kind === 'partly valid' || labelled;
    it(`reads ${kind} labelledby references ${labelled ? 'with' : 'without'} aria-label fallback`, () => {
      should(accounts(`${title}<nav ${naming}><p>Signed in as octo</p><a href="/logout">Sign out</a></nav>`)).eql(
        resolved ? [0] : [],
      );
    });
    it(`refuses a conflicting identity with ${kind} labelledby references ${labelled ? 'with' : 'without'} aria-label`, () => {
      should(accounts(`${session('octo')}${title}<section ${naming}><p>Signed in as other-person</p></section>`)).eql(
        [],
      );
    });
  }
