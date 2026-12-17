# A quicker, more visual email editor

The editor for emails and landing pages works: blocks are dragged, words are written in place, undo works. The slow parts are around it. The block list scrolls out of view and a click always adds at the very end, a picture takes four steps, there are three starting designs without a picture of them, and headings, buttons and columns come in one size.

## What changes

1. **Blocks beside the email.** The side panel has three tabs: "This block" (only with a block chosen), "Blocks" and "Look". Choosing a block opens its settings. A click on a block in the list adds it after the chosen one, in the same column when it fits there, or at the end when none is chosen.
2. **"+" between blocks** opens the same list at that place. It shows near the pointer, next to the chosen block, with the keyboard, and always in an empty place.
3. **Pictures.** Files dropped on the email are uploaded and placed where they were dropped; dropped on an empty picture, the file fills it. A click on an empty picture opens the library.
4. **Ready sections**: opening picture, picture beside text, three short items, quote, event details. Plain blocks once added, nothing linked.
5. **Eight designs**, shown as small pictures drawn from their own blocks in the brand's look. The owner's own templates get a picture too.
6. **Sizes**: heading small, medium, large; button small, medium, large and full width; two columns may be uneven (one side two thirds).
7. **Keyboard**: Delete removes, Cmd or Ctrl+D copies, Alt+up and Alt+down move, Escape leaves the words and then the block. Never while typing. A click on a heading or a text puts the cursor there at once.

Also: a landing page offers the product block only with a shop connected, as emails do.

## Rules

- An email that exists looks exactly the same. New settings are optional and absent by default; `tests/golden.test.ts` guards this.
- An empty picture may be saved, so a design with places for pictures does not stop autosave. It is left out of what is sent. The check before sending says how many are empty, and whether a button still leads to example.com. Neither stops the sending. (A flow still refuses example.com, as before.)
- A saved block still needs its picture.
- Columns, and sections with columns, never go inside a column: they land after it.
- Nothing is uploaded except pictures the owner drops or chooses.

## Where

- `lib/email/sizes.ts`: the numbers for headings, buttons and columns, shared by the email and the editor.
- `lib/email/designs.ts`: designs and sections. No database, so the browser can use it.
- `lib/email/tree.ts`: `insertBlocks`, `spotAfter`.
- `app/(app)/campaigns/[id]/edit/`: `builder.tsx` (what is chosen, adding, dragging, files, keys), `canvas.tsx` (the email), `side-panel.tsx` (the tabs), `choices.tsx` (the list), `look.tsx` (how a block looks, and the small pictures).
- `lib/mcp/tools-prepare.ts`: agents learn the new settings.

No migration.

## Other ways

Only the new sizes and columns: less work, but the slow parts stay. A ready-made editor: personal fields, saved blocks and content per person would have to be built again inside it.
