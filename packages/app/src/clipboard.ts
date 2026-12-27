// Copying a text that is made only after the click, such as a link whose view is packed first (issue #466).

/** The parts of a window that copying uses. */
export type ClipboardWindow = Pick<Window & typeof globalThis, 'navigator' | 'ClipboardItem' | 'Blob'>;

/**
 * Call it in the click itself: it asks the browser to take a text that comes later, and returns the function to give that text to. Safari
 * refuses to copy once the click is over. That function's promise is kept when the text is in the clipboard; it fails when the text
 * could not be made, or when the browser refuses. It may stay unused, when a dialog asks first: its button is a new click.
 */
export function copyInClick(w: ClipboardWindow = window): (text: Promise<string>) => Promise<void> {
  let give: (text: Promise<string>) => void = () => {};
  const later = new Promise<string>((ok) => (give = ok));
  let taken = Promise.resolve(false);
  try {
    const blob = later.then((text) => new w.Blob([text], { type: 'text/plain' }));
    blob.catch(() => {}); // the text could not be made: said below
    taken = w.navigator.clipboard.write([new w.ClipboardItem({ 'text/plain': blob })]).then(
      () => true,
      () => false,
    );
  } catch {
    /* a browser without it: writeText */
  }
  return (text) => {
    give(text);
    const copied = text.then(async (t) => {
      if (await taken) return;
      if (!w.navigator.clipboard) throw new Error('A page can only copy at an https address.');
      await w.navigator.clipboard.writeText(t);
    });
    copied.catch(() => {}); // whoever waits for it hears of it, also later
    return copied;
  };
}
