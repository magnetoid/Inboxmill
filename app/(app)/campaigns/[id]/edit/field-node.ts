// Personal fields while writing: {{first_name|there}} looks like a small label with the field's name, and is kept as the same plain text.
import { mergeAttributes, Node, nodeInputRule, nodePasteRule } from "@tiptap/core";
import { FIELD } from "./fields";

export const CHIP = "inline-block rounded bg-blue-soft px-1.5 font-sans text-[0.85em] font-medium leading-[1.5] text-blue";

/** The text's fields as the editor reads them. Those inside a link's address stay as they are. */
export const withChips = (html: string) => html.replace(/<[^>]*>|\{\{[^{}<>]*\}\}/g, (x) => (x[0] !== "<" && x.match(FIELD)?.[0] === x ? `<span data-field="">${x}</span>` : x));
/** Back to plain text, as it is saved and sent. */
export const withoutChips = (html: string) => html.replace(/<span data-field="">([^<]*)<\/span>/g, "$1");

export const FieldNode = Node.create<{ name: (tag: string) => string }>({
  name: "field",
  group: "inline",
  inline: true,
  atom: true,
  addOptions: () => ({ name: (tag) => tag }),
  addAttributes: () => ({ tag: { default: "", rendered: false } }),
  parseHTML: () => [{ tag: "span[data-field]", getAttrs: (el) => ({ tag: el.textContent ?? "" }) }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", mergeAttributes(HTMLAttributes, { "data-field": "" }), String(node.attrs.tag)],
  renderText: ({ node }) => String(node.attrs.tag),
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.className = `${CHIP} [&.ProseMirror-selectednode]:outline-2 [&.ProseMirror-selectednode]:outline-blue`;
      dom.contentEditable = "false";
      dom.textContent = this.options.name(node.attrs.tag);
      dom.title = node.attrs.tag;
      return { dom };
    };
  },
  addInputRules() {
    return [nodeInputRule({ find: new RegExp(`${FIELD.source}$`), type: this.type, getAttributes: (x) => ({ tag: x[0] }) })];
  },
  addPasteRules() {
    return [nodePasteRule({ find: FIELD, type: this.type, getAttributes: (x) => ({ tag: x[0] }) })];
  },
});
