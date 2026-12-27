"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { NodeSelection } from "@tiptap/pm/state";
import { FieldNode, withChips, withoutChips } from "./field-node";
import { fieldName, partsOf } from "./fields";
import { isPersonalLink } from "@/lib/email/merge";
import { Bold, Italic, Link as LinkIcon, List, ListOrdered, Underline } from "lucide-react";
import { useT } from "@/components/i18n";
import { m } from "@/lib/i18n/translate";

/** The start of a web address: the same in every language. */
const WEB = "https://";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Text written before the visual editor, as the editor wants it. */
export const textToHtml = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => `<p>${esc(p).replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>').replace(/\n/g, "<br>")}</p>`)
    .join("");

/** The last click on a block, `y` from the block's top: a text opens with the cursor there. */
export const clicked = { x: 0, y: 0, at: 0 };
/** When a block was last moved by a button or a key. In another column it is drawn anew, and must not take the focus from there. */
export const moved = { at: 0 };
export const justMoved = () => moved.at > clicked.at && Date.now() - moved.at < 1000;

/** Whether the two rows of buttons fit beside each other above a block. All in pixels on the screen. */
export const fitBeside = (block: number, tools: number, formatting: number) => tools + formatting + 8 <= block;

/** On a narrow screen a bar lies over the bottom of the page (see canvas.tsx): the line being written stays above it. */
const underBar = () => {
  if (typeof window === "undefined" || window.matchMedia("(min-width: 64rem)").matches) return {};
  return { scrollThreshold: { top: 0, right: 0, bottom: 76, left: 0 }, scrollMargin: { top: 5, right: 5, bottom: 84, left: 5 } };
};

/** Writing in place. Reports its cursor through `onActive`, so a personal field can be put there. */
export function RichText({ html, onChange, onActive }: { html: string; onChange: (html: string, words: string) => void; onActive: (insert: (tag: string) => void) => void }) {
  const t = useT();
  const change = useRef(onChange);
  change.current = onChange;
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [StarterKit.configure({ heading: false, blockquote: false, code: false, codeBlock: false, horizontalRule: false, link: { openOnClick: false, protocols: ["http", "https", "mailto", "tel"] } }), FieldNode.configure({ name: (tag) => fieldName(t, tag) })],
    content: withChips(html),
    editorProps: { attributes: { "aria-label": t("Text"), role: "textbox", "aria-multiline": "true", class: "outline-none min-h-[1.6em]" }, ...underBar() },
    onUpdate: ({ editor: e }) => change.current(withoutChips(e.getHTML()), e.getText({ blockSeparator: "\n\n" })),
    onFocus: ({ editor: e }) => onActive((tag) => e.isDestroyed || e.chain().focus().insertContent(partsOf(tag) ? { type: "field", attrs: { tag } } : { type: "text", text: tag }).run()),
  });
  // The formatting buttons lie above the text where there is room beside the block's own buttons, and else in it. A phone has less room than the email is wide.
  const bar = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [floating, setFloating] = useState(false);
  useLayoutEffect(() => {
    const own = bar.current;
    const block = own?.closest<HTMLElement>("[data-block-id]");
    if (!own || !block) return;
    const measure = () => setFloating(fitBeside(block.clientWidth, block.querySelector<HTMLElement>("[data-tools]")?.offsetWidth ?? 0, own.offsetWidth));
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(block);
    sizes.observe(own);
    return () => sizes.disconnect();
  }, [editor]);
  // Ready to write in at once, where the click was.
  useEffect(() => {
    if (!editor) return;
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed || justMoved() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "")) return;
      const text = editor.view.dom.getBoundingClientRect().top;
      const block = editor.view.dom.closest("[data-block-id]")?.getBoundingClientRect().top ?? text;
      // Buttons that stand in the text have pushed it down since the click.
      const pushed = text - (box.current?.getBoundingClientRect().top ?? text);
      const at = Date.now() - clicked.at < 1000 ? editor.view.posAtCoords({ left: clicked.x, top: block + clicked.y + pushed })?.pos : undefined;
      editor.commands.focus(at ?? "end", { scrollIntoView: false });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);
  // Undo, or a template, changed the words from outside. Never while someone types here: the page may be a letter behind.
  useEffect(() => {
    if (editor && !editor.isFocused && html !== withoutChips(editor.getHTML())) editor.commands.setContent(withChips(html), { emitUpdate: false });
  }, [editor, html]);
  const on = useEditorState({ editor, selector: ({ editor: e }) => (e ? { bold: e.isActive("bold"), italic: e.isActive("italic"), underline: e.isActive("underline"), link: e.isActive("link"), list: e.isActive("bulletList"), numbers: e.isActive("orderedList"), chip: e.state.selection instanceof NodeSelection && e.state.selection.node.type.name === "field" ? { tag: String(e.state.selection.node.attrs.tag), at: e.state.selection.from } : null } : null) });
  // The address being written for the chosen words, or null while nobody makes a link.
  const [link, setLink] = useState<{ url: string; bad: boolean } | null>(null);
  if (!editor) return null;
  const tools = [
    [m("Bold"), Bold, on?.bold, () => editor.chain().focus().toggleBold().run()],
    [m("Italic"), Italic, on?.italic, () => editor.chain().focus().toggleItalic().run()],
    [m("Underline"), Underline, on?.underline, () => editor.chain().focus().toggleUnderline().run()],
    [m("List"), List, on?.list, () => editor.chain().focus().toggleBulletList().run()],
    [m("Numbered list"), ListOrdered, on?.numbers, () => editor.chain().focus().toggleOrderedList().run()],
    [
      m("Link"),
      LinkIcon,
      on?.link,
      () => setLink({ url: editor.getAttributes("link").href ?? "", bad: false }),
    ],
  ] as const;
  const keepLink = () => {
    const url = link?.url.trim() ?? "";
    if (!/^(https?:\/\/|mailto:|tel:)\S+$/i.test(url) && !isPersonalLink(url)) return setLink({ url, bad: true });
    editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
    setLink(null);
  };
  const chip = on?.chip ? partsOf(on.chip.tag) : null;
  /** Other words for when the person has nothing in that field. The label stays chosen, so the box stays open. */
  const standIn = (words: string) => {
    if (!on?.chip || !chip) return;
    const other = words.replace(/[{}<>|]/g, "").slice(0, 100);
    const { at } = on.chip;
    editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(at, undefined, { tag: other.trim() ? `{{${chip.name}|${other}}}` : `{{${chip.name}}}` });
      tr.setSelection(NodeSelection.create(tr.doc, at));
      return true;
    });
  };
  return (
    <div ref={box}>
      <div ref={bar} role="toolbar" aria-label={t("Text formatting")} className={`email-tools ${floating ? "email-tools-above absolute -top-9 left-0 z-10" : "email-tools-within mb-2 mt-2 max-w-full flex-wrap"} inline-flex rounded-lg border border-line bg-white p-0.5 shadow-sm`}>
        {tools.map(([label, Icon, active, run]) => (
          <button key={label} type="button" aria-label={t(label)} aria-pressed={!!active} onMouseDown={(e) => e.preventDefault()} onClick={run} className={`grid h-7 w-7 place-items-center rounded-md ${active ? "bg-blue-soft text-blue" : "text-ink hover:bg-mist"}`}>
            <Icon size={14} />
          </button>
        ))}
      </div>
      {link && (
        <div className="mb-2 rounded-lg border border-line bg-white p-2 text-ink shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <input
              autoFocus
              type="text"
              inputMode="url"
              aria-label={t("Link address")}
              aria-invalid={link.bad}
              placeholder={WEB}
              value={link.url}
              onChange={(e) => setLink({ url: e.target.value, bad: false })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Enter") keepLink();
                else setLink(null);
              }}
              className="h-9 min-w-0 flex-1 basis-48 rounded-lg border border-line px-3 text-[13px]"
            />
            <button type="button" onClick={keepLink} className="inline-flex h-9 items-center rounded-lg bg-blue px-3 text-[13px] font-semibold text-white hover:bg-[#1b39c4]">
              {t("Save")}
            </button>
            {on?.link && (
              <button
                type="button"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setLink(null);
                }}
                className="inline-flex h-9 items-center rounded-lg border border-line px-3 text-[13px] font-semibold hover:bg-mist"
              >
                {t("Remove link")}
              </button>
            )}
            <button type="button" onClick={() => setLink(null)} className="inline-flex h-9 items-center rounded-lg px-2 text-[13px] font-semibold text-muted hover:text-ink">
              {t("Cancel")}
            </button>
          </div>
          {link.bad && <p role="alert" className="mt-1.5 text-xs text-stamp">{t("Start the address with https://, mailto: or tel:.")}</p>}
        </div>
      )}
      {on?.chip && chip && !link && (
        <label className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2 font-sans text-[13px] text-ink shadow-sm">
          {t("When there is none, write")}
          <input className="h-9 min-w-0 flex-1 basis-32 rounded-lg border border-line px-3 text-[13px]" value={/\|([^}]*)\}\}$/.exec(on.chip.tag)?.[1] ?? ""} onChange={(e) => standIn(e.target.value)} />
        </label>
      )}
      <EditorContent editor={editor} className="rich" />
    </div>
  );
}

// Shown while the block is not being edited. Built from the editor's own format, so nothing but plain text formatting gets through.
RichText.View = function View({ html }: { html: string }) {
  const t = useT();
  const editor = useEditor({ immediatelyRender: false, editable: false, extensions: [StarterKit.configure({ heading: false, blockquote: false, code: false, codeBlock: false, horizontalRule: false, link: { openOnClick: false } }), FieldNode.configure({ name: (tag) => fieldName(t, tag) })], content: withChips(html) }, [html]);
  return <EditorContent editor={editor} className="rich pointer-events-none" />;
};
