/** A failure the model should read and act on: the text goes back as the tool result. */
export class ToolError extends Error {
  override readonly name = 'ToolError';
}
