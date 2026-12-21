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

it('keeps unrelated, hidden and editable statements outside conflicting session evidence', () => {
  for (const extra of [
    '<article><p>Signed in as other-person</p></article>',
    '<nav aria-label="Help"><p>Signed in as other-person</p></nav>',
    '<nav aria-label="Account" style="display:none"><p>Signed in as other-person</p></nav>',
    '<nav aria-label="Session"><p contenteditable="true">Signed in as other-person</p></nav>',
  ])
    should(accounts(`${session('octo')}${extra}`)).eql([0]);
});
