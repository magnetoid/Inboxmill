// Which fields of a dialog hold something that would be lost with it. Without React, so it can be tested alone.

export type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const valueOf = (el: Field) => (el.type === "checkbox" || el.type === "radio" ? String((el as HTMLInputElement).checked) : el.value);

export function watchFields() {
  const before = new Map<Field, string>();
  const touched = new Set<Field>();
  const seen = (el: Field) => {
    if (!touched.has(el)) before.set(el, valueOf(el));
  };
  return {
    /** When the dialog opens, and after a save that leaves it open: what the fields hold now is what they are compared with. */
    start(fields: Iterable<Field>) {
      before.clear();
      touched.clear();
      for (const el of fields) seen(el);
    },
    /** A field somebody goes to. It may have come, or got its value, after the dialog opened. */
    seen,
    typed: (el: Field) => void touched.add(el),
    /** Only fields of a form count: a search box or a field that saves by itself has nothing to lose. */
    changed: () => [...touched].some((el) => el.isConnected && !!el.form && valueOf(el) !== before.get(el)),
  };
}
