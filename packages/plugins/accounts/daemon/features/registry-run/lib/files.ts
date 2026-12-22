/** Only references go on disk. The authenticated npm phase always pins its registry and disables every lifecycle. */
export const npmTokenVariable = (index: number): string => `NPM_TOKEN_${String(index)}`;

export function npmrcText(registry: string, variable: string): string {
  return `registry=https://${registry}/\nignore-scripts=true\n//${registry}/:_authToken=\${${variable}}\n`;
}
