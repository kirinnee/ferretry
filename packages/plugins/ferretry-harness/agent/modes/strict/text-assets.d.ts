/** The verbatim upstream prompt files, imported `with { type: 'text' }`: their contents, compiled into the binary. */
declare module '*.txt' {
  const text: string;
  export default text;
}
