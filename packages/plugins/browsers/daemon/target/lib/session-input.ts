import { loginEvidenceSource } from '../../challenges/recognise.ts';
import type { BrowserInputFacts } from './contracts.ts';
import type { InputCdpSession, InputSubject } from './fields.ts';
import { ask, objectOf, Refusal, type IsolatedWorlds, type TrustedField } from './input-worlds.ts';

type ActionResult = 'acted' | 'refused' | 'uncertain';

/** Only machine password changes use this path; owner writes and grant fills keep native input. */
export class SessionInput {
  private constructor(
    private readonly session: InputCdpSession,
    private readonly documentId: string,
    private readonly expected: BrowserInputFacts & { readonly sessionAccount: string },
  ) {}

  static async bind(
    subject: InputSubject,
    expected: BrowserInputFacts,
    worlds: IsolatedWorlds,
  ): Promise<SessionInput | undefined> {
    if (expected.sessionAccount === undefined) return undefined;
    const session = await subject.cdp.page();
    const reply = await ask(session, 'Runtime.evaluate', {
      expression: 'document',
      contextId: await worlds.rootContext(session),
    });
    const documentId = objectOf(reply.result).objectId;
    if (typeof documentId !== 'string') throw new Refusal();
    return new SessionInput(session, documentId, { ...expected, sessionAccount: expected.sessionAccount });
  }

  /** Account, document and focus proof and the action are one synchronous isolated-world browser call. */
  async perform(session: InputCdpSession, field: TrustedField, value?: string): Promise<ActionResult> {
    // An out-of-process frame cannot share the root document's proof or its remote objects.
    if (session !== this.session || field.contextId !== field.rootContextId) return 'refused';
    const inserting = value !== undefined;
    const source = `function (approvedDocument, origin, value) {
      /* session-bound ${inserting ? 'insert' : 'submit'} */
      let began = false;
      try {
        // A form's own controls hide its properties and methods (a control named "method" answers form.method), in this world too:
        // everything read off the form comes from the prototypes, captured once here.
        const formProto = HTMLFormElement.prototype, elementProto = Element.prototype, nodeProto = Node.prototype;
        const getter = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
        const methodOf = getter(formProto, 'method'), connectedOf = getter(nodeProto, 'isConnected'), documentOf = getter(nodeProto, 'ownerDocument');
        const hasAttribute = elementProto.hasAttribute, setAttribute = elementProto.setAttribute, removeAttribute = elementProto.removeAttribute;
        const requestSubmit = formProto.requestSubmit;
        const doc = this.ownerDocument;
        if (doc !== approvedDocument || doc !== document || !this.isConnected || location.origin !== origin) return 'refused';
        let active = doc.activeElement;
        while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
        if (active !== this) return 'refused';
        const form = this.form;
        if (!(form instanceof HTMLFormElement) || !connectedOf.call(form) || documentOf.call(form) !== doc || typeof requestSubmit !== 'function') return 'refused';
        ${inserting ? "if (typeof Document.prototype.execCommand !== 'function' || !Document.prototype.queryCommandSupported.call(doc, 'insertText')) return 'refused';" : ''}
        // The browser's own Enter rule: the form's first submit button in tree order, from the field's own root.
        const root = this.getRootNode();
        const scope = root instanceof ShadowRoot || root instanceof Document ? root : doc;
        const submitter = [...scope.querySelectorAll('button, input')].find(element => element.form === form &&
          ((element instanceof HTMLButtonElement && element.type === 'submit') ||
          (element instanceof HTMLInputElement && (element.type === 'submit' || element.type === 'image'))));
        // No button: Enter does nothing, so nothing may submit. A disabled one (its own or a fieldset's) is judged only in the submit call:
        // a Save the page enables once the boxes are filled is disabled while the first character is typed.
        if (!submitter${inserting ? '' : " || submitter.matches(':disabled')"}) return 'refused';
        // A GET the page asked for in words (a form with no method at all may be a script-handled page form) would put the old and the new password in the URL.
        const stated = submitter.hasAttribute('formmethod') ? submitter.formMethod : hasAttribute.call(form, 'method') ? methodOf.call(form) : 'unstated';
        if (String(stated).toLowerCase() === 'get') return 'refused';
        const unstated = stated === 'unstated';
        const accounts = (${loginEvidenceSource([this.expected.sessionAccount])})().accounts;
        if (!Array.isArray(accounts) || accounts.length !== 1 || accounts[0] !== 0) return 'refused';
        began = true;
        ${
          inserting
            ? "if (!Document.prototype.execCommand.call(doc, 'insertText', false, value)) return 'refused';"
            : `// A form with no method at all is a page form whose script should handle the submit. If that script did not run (it failed
              // to load) or stopped the event, the browser's own submission would be a GET with every value in the URL: refuse it
              // after the page's handlers (bubble phase on the window), and as a backstop make it a POST for this one call.
              let stopped = false;
              const guard = event => {
                if (event.target !== form || event.defaultPrevented) return;
                event.preventDefault();
                stopped = true;
              };
              try {
                if (unstated) {
                  window.addEventListener('submit', guard, false);
                  setAttribute.call(form, 'method', 'post');
                }
                requestSubmit.call(form, submitter);
              } finally {
                if (unstated) {
                  window.removeEventListener('submit', guard, false);
                  removeAttribute.call(form, 'method');
                }
              }
              if (stopped) return 'uncertain';`
        }
        return 'acted';
      } catch { return began ? 'uncertain' : 'refused'; }
    }`;
    try {
      const reply = await ask(session, 'Runtime.callFunctionOn', {
        objectId: field.objectId,
        functionDeclaration: source,
        arguments: [{ objectId: this.documentId }, { value: this.expected.origin }, ...(inserting ? [{ value }] : [])],
        returnByValue: true,
      });
      const result = objectOf(reply.result).value;
      return result === 'acted' || result === 'refused' ? result : 'uncertain';
    } catch {
      // A lost browser reply cannot say whether the action already ran. Never retry or expose its error.
      return 'uncertain';
    }
  }
}
