// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/util/bom.ts and
// src/tool/edit.ts (line-ending helpers) — MIT, Copyright (c) 2025 opencode. Changes: Effect removed, pure functions.

const BOM_CODE = 0xfeff;
const BOM = String.fromCharCode(BOM_CODE);

export function splitBom(text: string): { readonly bom: boolean; readonly text: string } {
  if (text.charCodeAt(0) !== BOM_CODE) return { bom: false, text };
  return { bom: true, text: text.slice(1) };
}

export function joinBom(text: string, bom: boolean): string {
  const stripped = splitBom(text).text;
  return bom ? BOM + stripped : stripped;
}

export function decodeFile(bytes: Uint8Array): { readonly bom: boolean; readonly text: string } {
  return splitBom(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
}

export const normalizeLineEndings = (text: string): string => text.replaceAll('\r\n', '\n');
export const detectLineEnding = (text: string): '\n' | '\r\n' => (text.includes('\r\n') ? '\r\n' : '\n');
export const convertToLineEnding = (text: string, ending: '\n' | '\r\n'): string =>
  ending === '\n' ? text : text.replaceAll('\n', '\r\n');
