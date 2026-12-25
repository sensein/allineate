// Neuroglancer's URL-safe form of JSON (issue #120), which its own "#!" links may use besides plain JSON: strings in single or
// double quotes, and "_" or "&" in place of the comma, so that a link needs less percent-encoding. The rules are those of
// urlSafeToJSON in Neuroglancer's src/util/json.ts at the pinned commit (Copyright 2016 Google Inc., Apache License 2.0), written
// as one pass over the text: a long link with an open quote takes no longer than any other. One difference: text after a quote that
// nothing closes is never read as JSON, where Neuroglancer now and then finds a string in it. Pure.

/** a string in single quotes (its inside captured) or in double quotes; a quote nothing closes, with all that follows; a comma */
const PIECE = /'([^'\\]*(?:\\.[^'\\]*)*)'|"[^"\\]*(?:\\.[^"\\]*)*"|["'][^]*|[_&]/g;

/** The text in the URL-safe form as JSON text. Text that is JSON already stays as it is; anything else fails in JSON.parse. */
export function urlSafeToJson(text: string): string {
  return text.replace(PIECE, (piece, inner?: string) => {
    if (piece === '_' || piece === '&') return ',';
    if (inner === undefined) return piece;
    // in double quotes: `"` needs a backslash, `\'` must lose its own, every other escape stays
    return `"${inner.replace(/\\.|"/g, (c) => (c === '"' ? '\\"' : c === "\\'" ? "'" : c))}"`;
  });
}
