/** The demo Claude's install page shows in the frame's demo column. */

/** A terminal typing the command the Install button runs (the installer's own plan, never made up here), then the answer. */
export const InstalledDemo = ({ command }: { readonly command: string }) => (
  <div
    className="cc-term"
    role="img"
    aria-label={`A terminal running ${command}, then Claude Code is installed`}
    data-demo="installed"
    data-demo-tool="Claude"
  >
    <p className="cc-term__line">
      <span aria-hidden="true">$ </span>
      <span className="cc-term__cmd" data-demo-command="">
        {command}
      </span>
    </p>
    <p className="cc-term__line cc-term__done">Claude Code is installed.</p>
  </div>
);
