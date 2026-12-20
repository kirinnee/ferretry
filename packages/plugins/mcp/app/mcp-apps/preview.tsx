import { useEffect, useRef, useState } from 'react';

/** The chat's own sealed shell, without a bridge, data, daemon client or any handling of app requests. */
export function McpScreenPreview({ html, name }: { readonly html: string; readonly name: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    const frame = ref.current;
    if (frame === null) return;
    let port: MessagePort | undefined;
    let loads = 0;
    let closed = false;
    const stop = () => {
      closed = true;
      port?.close();
      setEnded(true);
    };
    // No third-party code exists before the port is offered; only later loads can be its navigation.
    const loaded = () => {
      if (++loads > 1 && port !== undefined) stop();
    };
    const ready = (event: MessageEvent) => {
      if (closed || port !== undefined || event.source !== frame.contentWindow || event.data?.kind !== 'shell-ready')
        return;
      const channel = new MessageChannel();
      port = channel.port1;
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      port.postMessage({
        kind: 'render-app',
        source: html,
        scheme: document.documentElement.dataset.theme?.includes('dark') ? 'dark' : 'light',
      });
      // No onmessage handler: tools, links, drafts and data requests from a preview have no recipient.
    };
    window.addEventListener('message', ready);
    frame.addEventListener('load', loaded);
    frame.src = '/mcp-app.html';
    const timeout = window.setTimeout(stop, 20_000);
    return () => {
      closed = true;
      window.clearTimeout(timeout);
      port?.close();
      window.removeEventListener('message', ready);
      frame.removeEventListener('load', loaded);
    };
  }, [html]);
  if (ended)
    return (
      <p className="m-0 text-meta text-muted" role="status">
        Preview ended. The full text is below.
      </p>
    );
  return (
    <iframe
      ref={ref}
      title={`Preview of ${name}`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="w-full border-0"
      style={{ height: '240px' }}
      data-mcp-screen-preview=""
    />
  );
}
