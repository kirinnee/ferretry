/**
 * The sheets an MCP App can make the PARENT draw: a tool call to approve, and a link to open.
 *
 * THEY LIVE OUTSIDE THE FRAME, in this document, drawn by this code from facts the bridge parsed — never from markup
 * the app supplied. That is the whole point: the app cannot restyle, cover or auto-click them. The call sheet shows
 * the server, the tool and EVERY argument as the JSON that would be sent (a cut-off argument is an argument the
 * person did not agree to); the link sheet shows the full address. The focused button is always the refusal, and
 * Escape refuses.
 */
import { Button } from '@ferretry/app/ui';
import { useEffect, useRef } from 'react';
import type { McpAppConsent, McpAppToolRequest } from './mcp-app-bridge.ts';
import './mcp-app.css';

export type McpAppSheet =
  | { readonly kind: 'call'; readonly request: McpAppToolRequest; readonly answer: (answer: McpAppConsent) => void }
  | { readonly kind: 'link'; readonly url: string; readonly answer: (yes: boolean) => void };

export function McpAppSheetView({ appName, sheet }: { readonly appName: string; readonly sheet: McpAppSheet }) {
  const refuse = useRef<HTMLButtonElement | null>(null);
  // Re-focus the safe button whenever a NEW sheet replaces this one, though the body never reads `sheet`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sheet` is the trigger, not a value read
  useEffect(() => {
    refuse.current?.focus();
  }, [sheet]);
  const deny = (): void => (sheet.kind === 'call' ? sheet.answer('deny') : sheet.answer(false));

  return (
    <section
      aria-label={sheet.kind === 'call' ? 'Allow this app to call a tool?' : 'Open this link?'}
      aria-modal="false"
      className="fy-mcp-app-sheet"
      data-mcp-app-sheet={sheet.kind}
      onKeyDown={event => {
        if (event.key === 'Escape') deny();
      }}
      role="alertdialog"
    >
      {sheet.kind === 'call' ? (
        <>
          <p className="fy-mcp-app-sheet__ask">
            <strong>{appName}</strong> wants to run <code>{sheet.request.tool}</code> on{' '}
            <code>{sheet.request.server}</code>.
          </p>
          <pre className="fy-mcp-app-sheet__args" data-mcp-app-arguments="">
            {JSON.stringify(sheet.request.arguments, null, 2)}
          </pre>
          <div className="fy-mcp-app-sheet__actions">
            <Button onClick={() => sheet.answer('deny')} ref={refuse} type="button" variant="outline">
              Deny
            </Button>
            <Button data-mcp-app-allow="once" onClick={() => sheet.answer('once')} type="button" variant="outline">
              Allow once
            </Button>
            <Button data-mcp-app-allow="tool" onClick={() => sheet.answer('tool')} type="button" variant="outline">
              Allow this tool until the ferret stops
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="fy-mcp-app-sheet__ask">
            <strong>{appName}</strong> wants to open this link in a new tab:
          </p>
          <pre className="fy-mcp-app-sheet__args" data-mcp-app-link="">
            {sheet.url}
          </pre>
          <div className="fy-mcp-app-sheet__actions">
            <Button onClick={() => sheet.answer(false)} ref={refuse} type="button" variant="outline">
              Don’t open
            </Button>
            <Button data-mcp-app-open="" onClick={() => sheet.answer(true)} type="button" variant="outline">
              Open
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
