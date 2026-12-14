## Context

- `BlocksUI` (`packages/ui/src/Blocks/Blocks.ts`) listens on the contenteditable blocks holder:
  - It forwards `keydown` as `KeydownUIEvent`. Plugins act first, and `BlocksUI` skips its own handling when a plugin called `preventDefault()`.
  - It forwards `copy` as `CopyUIEvent` without calling `preventDefault()`.
  - It turns every `beforeinput` into `BeforeInputUIEvent` and always calls `preventDefault()`, including when the target is a native `<input>` or `<textarea>`; for those it reads `data` from `e.data`.
  - It has no `paste` listener.
- Native inputs inside a block can't be model inputs: `DOMBlockToolAdapter.setInput` throws for `HTMLInputElement` and `HTMLTextAreaElement`. A `beforeinput` from one has no target ranges in a model input, so no adapter acts on it, and because `BlocksUI` prevented it, the browser doesn't either. Today typing or pasting into such an input does nothing.
- `DOMBlockToolAdapter` handles `insertFromPaste` like typing: it deletes the selected text in its own input, then calls `api.text.insert` with `text/plain`. The browser fires `paste` before `beforeinput`, and calling `preventDefault()` on `paste` stops `beforeinput` from firing. So whether the plugin handles a paste decides which of the two paths runs.
- `ClipboardPlugin` writes `{ blocks: api.selection.selectedBlocks }`:
  - `selectedBlocks` (`SelectionManager.ts`) returns the whole serialized block, ids included, for each block that has a segment in the selection. Blocks without text inputs have no segment and are left out. For a collapsed caret it returns the caret's block, so Ctrl+C with nothing selected still reaches the plugin.
  - Serialized blocks always carry a `plugins` object, empty when no plugin stored data.
  - `EditorDocument.addBlock` throws `BlockAlreadyExistsError` for a duplicate id; without an id, the model generates one.
- The `plugin-block-data` spec treats a block created by `split` as new: it gets no plugin data.
- `api.selection.caretIndex` is a `TextIndex` (one segment per input the selection touches, each `{ blockIndex, dataKey, textRange }`), a `BlockIndex`, or `null`:
  - Segments come from inputs the DOM range *intersects*. A range that ends at offset 0 of the next block's input (a drag or triple-click) yields a collapsed `[0, 0]` segment in that block; a range that starts at the very end of an input yields a collapsed `[len, len]` segment.
  - The index is updated on `selectionchange`. After local block changes it keeps the old block positions until the caret is moved again.
- `blocks.split` follows Enter:
  - at offset 0 of the first input it inserts an empty block before;
  - at the end of the last input it inserts an empty block after;
  - otherwise it removes the rest of the split input and every later input from the block. With `canBeSplit`, they become a new block of the same tool; without it, their text is joined into one new default block, so later inputs lose their structure.
- `text.insert` takes a plain string, and the inserted text takes the formatting of the run it lands in. `text.format` and `text.unformat` apply or remove one inline tool on a range; `text.getFragments` reads the fragments of a range.
- `BlockToolFacade.importTextContent(value, fragments)` turns text into a tool's data through `conversionConfig.import`, and throws if the tool has none.
- Plugins are constructed before tools are loaded (`core/src/index.ts`), and learn about block and inline tools from `core:tool:loaded`, as `shortcuts-plugin` does.
- `BlockNode` turns block data into nodes, joining nested keys with `.` into key paths. A block tool's `render()` is awaited by `BlockRenderer`, and its errors are only logged, so a block with data its tool can't render stays in the model.
- Inline tools turn fragment data into DOM. `inline-link` sets `href` from `data.href` without checking the scheme.
- Open proposals this design uses:
  - [#208](https://github.com/editor-js/document-model/pull/208) `merge-blocks-on-delete`:
    - `blocks.merge({ index })` removes a range that spans blocks and joins its edges. It returns `MergeResult` `{ block, key, offset }`, where `block` is the **id** of the block that survives: the start block, or the end block when the start block is left empty (its Decision 4). The surviving block keeps only what the absorbed block's `conversionConfig.export` carries.
    - `blocks.getTextKeys({ block })` lists a block's text inputs from the model, in the model's data order.
    - Its D6 describes the formatting clean-up after appending text: `getFragments` and `unformat` over exactly the inserted range, then `format` the content's own fragments.
  - [#201](https://github.com/editor-js/document-model/pull/201) `undo-group-by-task`: all local changes made in one browser task are one undo step, in core's and in collaboration's undo managers. Its R7: undoing a text removal re-inserts the text without its formatting. It builds on [#211](https://github.com/editor-js/document-model/pull/211) `add-data-node-operations`, which builds on [#210](https://github.com/editor-js/document-model/pull/210) `fix-ot-client-convergence`.
  - [#209](https://github.com/editor-js/document-model/pull/209) `add-tool-input-events`: tools receive `keydown`, and later possibly `beforeinput`, as DOM events on their inputs.
  - [#213](https://github.com/editor-js/document-model/pull/213) `internal-node-ids`: a caret whose block is removed falls back to a `BlockIndex`.

## Goals / Non-Goals

**Goals:**
- Paste `application/x-editor-js` blocks and multi-line plain text as blocks; paste one line of text inline.
- Place content predictably around the caret, without leaving empty blocks behind and without joining or removing blocks the user didn't select.
- One paste is one undo step.
- Keep core free of paste logic: the plugin uses only `EditorAPI`.
- Treat the clipboard as untrusted input, and check every precondition before changing the document.
- Fall back to the native path whenever the plugin can't handle the paste, and make the native path work in native inputs.
- Make copy safe to paste back: no ids, no whole-block payload for a selection inside one block, no clipboard overwrite when nothing is selected, and the same blocks paste would remove.

**Non-Goals** (everything [#137](https://github.com/editor-js/document-model/issues/137) lists beyond plain text and `x-editor-js`, plus):
- HTML parsing and sanitizing; `text/html` is not read.
- The tool `pasteConfig` (tags, patterns, files).
- Read-only mode.
- Cut and drop.
- Clipping partially selected edge blocks when copying across blocks.
- Copying a selection inside one input with its formatting (an inline payload). Today such a copy pastes back as plain text.
- Tools handling paste in their own inputs (see D12).
- Connecting native inputs to the model.

## Decisions

### D1. Paste lives in `ClipboardPlugin`

Copy and paste share the `application/x-editor-js` format, so one package owns both ends of it. The plugin only calls `EditorAPI`; core and the model get nothing paste-specific.

*Rejected:* a separate `paste-plugin` package. It would split one format across two packages and duplicate the tool bookkeeping. *Rejected:* a core method such as `api.document.insertContent(index, blocks)`. Placement depends on paste policy (when to inline, when to replace a block), which is plugin logic.

### D2. `BlocksUI` forwards `paste`, and leaves native inputs to the browser

- `BlocksUI` dispatches `PasteUIEvent({ nativeEvent })` from the holder's `paste` listener and does not call `preventDefault()`, like `copy`. The plugin calls `preventDefault()` only once it has decided to handle the paste. When it doesn't, the browser fires `beforeinput` with `insertFromPaste`, and the adapter's existing path runs.
- `BlocksUI` no longer calls `preventDefault()` on a `beforeinput` whose target is a native input, and dispatches no `BeforeInputUIEvent` for it. No adapter can act on such an event, so preventing it only made typing and pasting in native inputs do nothing. The browser now edits the input natively, as it does outside the editor. The `isNativeInput` branch that read `e.data` goes away with it.

*Rejected:* only special-casing paste into native inputs. Typing there is broken the same way, and the fix is the same line.

### D3. Three stages: read, check, apply

```
ui:paste ─▶ #onPaste(e)
             ├─ no clipboardData, or target is a native input ─────▶ return (native path)
             ├─ selection = normalize(api.selection.caretIndex)
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ content = read(clipboardData, tools, defaultTool)        pure
             │     → { kind: 'inline', value, fragments } | { kind: 'blocks', blocks } | null
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ plan = plan(content, selection, facts)                   pure, may return null
             │     null ───────────────────────────────────────────▶ return (native path)
             ├─ nativeEvent.preventDefault()
             ├─ end = apply(plan)                                        EditorAPI calls only
             └─ requestAnimationFrame(() => placeCaret(end))
```

- `read` (`src/paste/read.ts`) is a pure function of the clipboard strings and the known tools.
- `plan` (`src/paste/plan.ts`) decides **what** to do: which selection branch, which placement row, which blocks to insert. It reads the facts it needs through the API beforehand (block ids, tool names, text keys, text lengths), checks every precondition (D10), and returns `null` when one fails.
- `apply` (`src/paste/apply.ts`) makes the calls. Values that only exist once earlier calls have run are computed here: the junction returned by `merge`, the fragments inherited by the inserted text (D9), and the id of the last pasted block (D13). It is the only code that changes the document.

*Rejected:* one method that reads and mutates as it goes. It can't decide to fall back before it has changed the document.

### D4. Reading the clipboard

1. **`application/x-editor-js`**, if present. Parse with `JSON.parse` in `try/catch`, and validate each entry (D5). Each kept entry becomes `{ name, data }`: `id`, `plugins` and any other keys are dropped. If no entry is kept, go on to `text/plain`. A V2 payload, a top-level array of `{ tool, data }`, has no `blocks` array and falls back to `text/plain` too.
2. **`text/plain`**. Split on `\r\n`, `\r` and `\n`, and drop blank lines (only whitespace).
   - No line left → `null`.
   - One line → inline `{ value: line, fragments: [] }`.
   - Several lines → one block per line, `{ name: defaultBlock, data: defaultFacade.importTextContent(line, []) }`. `importTextContent` is called inside `try/catch`; if it throws (no `conversionConfig.import`, or an import function that fails), `read` returns `null`.

Pasted blocks get no plugin data, for the same reason `split` gives none to the block it creates: the block is new, and plugin data such as comments or review state belongs to the block it was copied from. Copy still writes non-empty `plugins` (D11).

### D5. Validating payload entries

The clipboard can be written by any page, so a payload entry is untrusted. An entry is kept only when:
- `name` is a string naming a registered block tool;
- `data` is a plain object (not an array, not `null`) whose keys don't contain `.` at any level, and whose nesting is at most 8 levels deep;
- every text node in `data` (an object whose `NODE_TYPE_HIDDEN_PROP` is `BlockChildType.Text`) has a string `value` and a `fragments` array;
- when the tool's `conversionConfig.import` is a key path, `data` holds a valid text node at that path. This catches data such as `{}` or a V2-style `{ text: "plain string" }`, which would become a value node where the tool expects a text input.

Fragments are then cleaned (D6). Other values in `data` are passed to the tool as they are. Tools already receive saved data this way; on paste the data comes from outside, which R9 records.

### D6. Cleaning fragments

A fragment of a text node is kept only when:
- its `tool` names a registered inline tool;
- its `range` is two integers with `0 <= start < end <= value.length`;
- its `data`, if present, is a plain object;
- if its `data` has an `href`, the `href` is a string and `new URL(href, 'https://base.invalid/').protocol` is `http:`, `https:` or `mailto:`.

Parsing with `URL` resolves relative links against the dummy base, and applies the same normalization a browser does: leading whitespace and control characters, tabs or newlines inside the scheme, and upper case all reduce to the real scheme, so `" javascript:"` or `"java\tscript:"` are rejected. The check keys on `href`, not on the tool's name, so it holds whichever tool renders the link. Text whose fragments are dropped is kept, unformatted.

### D7. Normalizing the selection

`normalize` turns `caretIndex` into one of:
- `null`: `caretIndex` is `null`, or an `Index` that is neither a `TextIndex` nor a `BlockIndex`. The plugin leaves the paste to the browser.
- **block**: a `BlockIndex` `b`.
- **text**: a `TextIndex` whose segments are trimmed first:
  - The first segment is dropped when it is collapsed at the end of its input, and the last segment is dropped when it is collapsed at offset 0 of its input. Each is dropped only if at least one **non-collapsed** segment remains afterwards.
  - So a drag that ends at the start of the next block no longer reaches into it, while a selection with nothing but collapsed segments, such as one covering only a block boundary, is kept as it is.

  The result is classified by its remaining segments:
  - **caret**: one collapsed segment;
  - **in-input**: one non-collapsed segment;
  - **in-block**: several segments, all in one block;
  - **cross-block**: segments in two or more blocks. This includes a selection covering only a block boundary (`A[len, len]`, `B[0, 0]`), which therefore behaves like typing over it: inline content joins A and B, block content goes between them.

The same trimming is used by copy (D11).

### D8. Placement

**Block selection.** When the selection is **block** `b`, the content is inserted as blocks at `b + 1`, inline content wrapped as one default-tool block. Nothing below applies.

**Clearing a text selection:**
- **caret:** the junction is the caret.
- **in-input:** `text.remove` the range; the junction is its start.
- **in-block:** `text.remove` each segment's range, last segment first, so earlier offsets stay valid; the junction is the first segment's start.
- **cross-block, inline content:** `blocks.merge({ index })` (#208), with an index built from the **trimmed** segments (`Index.fromCompositeSegments`), not `caretIndex` itself. It removes the range and the blocks between and joins the edges, as typing over the selection would. The junction is `MergeResult`; its `block` id is turned into an index with `getIndexById`. The content is inserted there inline (D9), whatever its tool.
- **cross-block, block content:** the edges are **not** joined. With the trimmed range from `(A, kA, s)` to `(B, kB, e)`:
  1. resolve the ids of A, B and every block between them, by index range, so blocks without text inputs are included;
  2. remove `[s, end]` from `kA`, and empty every later input of A that the range covers;
  3. remove `[0, e]` from `kB`, and empty every earlier input of B that the range covers;
  4. `blocks.delete` each block between, by id;
  5. delete A or B if all its text inputs are now empty.

  The blocks are then inserted where the deleted range was: right after A, or at A's former index when A was deleted. The placement table doesn't apply.

  *Rejected:* `merge({ index })` followed by block placement. `merge` converts B into the surviving block, so B's tool and everything outside its export (a quote's caption, even when it wasn't selected) would be lost.

**Placing at the junction** (caret, in-input and in-block selections). Let `H` be the block at the junction, `b` its index, `k` the input, `o` the offset, `len` the input's length, and `keys = getTextKeys({ block: b })`. Checked in order:

| Content | Condition | Calls |
|---|---|---|
| inline | always | `text.insert` at `o`, then D9 |
| one block | its tool is `H`'s tool and its `data` holds exactly one text node | as inline, with that node's `value` and `fragments` |
| blocks | every text input of `H` is empty | `insertMany` at `b + 1`, then `blocks.delete(H)` |
| blocks | `o === 0`, and every input before `k` in `keys` is empty | `insertMany` at `b` |
| blocks | `o === len`, and every input after `k` in `keys` is empty | `insertMany` at `b + 1` |
| blocks | otherwise | `blocks.split` at `(b, k, o)`, `insertMany` at `b + 1` |

The empty block is deleted after the insert, so collaborators never see a document without blocks. The block at the junction is never merged into another block, and is removed only when it has no text left. The last row is Enter followed by an insert, with Enter's rules: for a tool without `canBeSplit` (such as `header`) the second part becomes a default block, and for such a tool with several inputs, the inputs after the caret lose their structure ([R10]).

*Rejected:* split at the caret, insert, then join both edges with `blocks.merge({ block })`. Joining the split-off tail into the last pasted block drops the tail's other inputs, and it creates and removes blocks for a one-line paste.

### D9. Inline formatting

`text.insert` makes the inserted text take the formatting of the run it lands in. For both plain text and payload text, after the insert at `o` of `n` characters, in `apply`:
1. for each inline tool `text.getFragments` reports over `[o, o + n)`, `text.unformat` exactly that range;
2. `text.format` each cleaned fragment of the content, shifted by `o`.

So pasted text keeps its own formatting and nothing else. This follows #208's D6 clean-up and uses only public `TextAPI` methods.

### D10. Checking before changing

`plan` returns `null`, and the paste falls back, when a precondition fails:
- a segment's block or key doesn't resolve (`getIdByIndex`, `getTextKeys`);
- inline content must be wrapped as a default block (block selection) and the default tool's `importTextContent` throws.

Values computed during `apply` can't be checked in advance. `apply` runs inside `try/catch`: an unexpected error is logged with `console.error` and the remaining calls are skipped. Changes made before the error stay, and are undone in one step like the rest.

### D11. What copy writes

- Copy trims the selection as in D7. It returns without `preventDefault()` when nothing non-collapsed is selected, so the browser handles the empty copy and the user's clipboard is kept.
- `application/x-editor-js` is written only when the selection is a `BlockIndex`, or a trimmed `TextIndex` in two or more blocks. Otherwise only `text/plain` and `text/html` are written.
- The payload holds every block from the first to the last block of the trimmed selection, by index range, including blocks without text inputs (an image or a delimiter between the edges). It is built from the blocks' serialized data, not from `selectedBlocks`, which follows the untrimmed segments and skips blocks without text. Copy then holds the same blocks that pasting over the same selection removes.
- Each entry is `{ name, data }`, plus `plugins` when the block's plugin data is non-empty. No `id`.

*Rejected:* clipping edge blocks to the selected text. It's the right long-term fix but needs to know which data each tool's text lives in (R1).

### D12. The plugin decides before tools

The plugin decides on every paste in the editor, and a handled paste never reaches `beforeinput`. If tools get `beforeinput` forwarded ([#209](https://github.com/editor-js/document-model/pull/209)), a tool would therefore never see a paste the plugin handled. When tool-level paste is designed, it needs an explicit hand-off, for example a cancelable event on the tool's input dispatched before the plugin decides. This change doesn't add one.

### D13. Caret after the paste

`apply` returns where the content ends:
- inline: the block id, key and `o + n`;
- blocks: the id of the last pasted block, read with `getIdByIndex` right after `insertMany`.

The caret is placed in `requestAnimationFrame`, as `BlockToolAdapter` does after a split. The callback resolves the block's current index with `getIndexById`, takes the last of `getTextKeys`, and calls `api.selection.getCaret()?.update(Index.text([{ blockIndex, dataKey, textRange: [end, end] }]))`, with `end` from `text.get` for blocks. If the block is gone or has no text input, the caret isn't moved. The plugin cancels a pending frame on `destroy()`.

The frame only waits for tools that attach their inputs synchronously in `render()`. For a tool that renders asynchronously, the model caret is still set; the DOM caret follows once its inputs are attached, or not at all.

### D14. One paste, one undo step

Every call in D8–D9 runs synchronously in the `ui:paste` handler. With #201, both core's and collaboration's undo managers record them as one step. Effects of #201's rules:
- a one-character inline paste right after typing joins the typing step;
- a keystroke already queued in the same task joins the paste's step;
- undoing restores removed text without its formatting (#201's R7), see R8.

## Risks / Trade-offs

- **[R1] A partial selection across blocks still copies whole blocks.** Selecting from the middle of block 1 to the middle of block 2 pastes both blocks in full. → Known limitation until copy clips edge blocks.
- **[R2] Only one block of the same tool is pasted inline.** Pasting a paragraph into the middle of a heading splits the heading, and the second part becomes a paragraph. → Matches V2 (R15), and Enter's existing rule.
- **[R3] Several operations per paste.** Formatting is `1 + unformat + format` operations, and a paste over a selection across blocks is several removes and deletes. → One undo step locally; collaborators get ordinary operations. A `text.insert` that takes fragments would be a general `TextAPI` addition, not part of this change.
- **[R4] Blank lines are dropped.** → Matches V2 and avoids runs of empty blocks; easy to change in `read`.
- **[R5] Missed `core:tool:loaded` events.** → Plugins are constructed before tools are loaded, the same assumption `shortcuts-plugin` makes. A test pins it.
- **[R6] Copy writes plugin data to other applications.** Comments or other plugin data leave the editor with the payload. → Kept so that other readers see complete blocks; paste drops it. A per-plugin opt-out can be added if it matters.
- **[R7] Breaking clipboard format (no ids).** → Nothing in the repository reads ids from the payload; paste accepts payloads with ids.
- **[R8] Undo loses formatting of removed text.** A paste that removes formatted text, or splits a block with formatting after the caret, is undone without that formatting. → Inherited from #201's R7; it applies to typing over a selection and to Enter in the same way.
- **[R9] Block tools receive untrusted data on paste.** D5 checks the structure the model and the tool's import key rely on, and D6 checks links. Other values in `data` (a header's level, an image's URL) reach the tool unchecked, and a tool that fails to render leaves its block in the model with only a logged error. → Tools should treat their data as untrusted; sanitizing pasted data in general belongs with the HTML work (R5 of #137).
- **[R10] Splitting a multi-input block without `canBeSplit` loses its structure.** Pasting blocks into the middle of such a block joins the text of the inputs after the caret into one default block, as Enter does today. → Inherited from `split`; fixing it belongs to `split`, not to paste.
- **[R11] Native inputs now edit natively.** `BlocksUI` stops preventing `beforeinput` in them (D2), which changes typing as well as paste. Their content was never in the model, so nothing changes in saved data. → A test pins that no `BeforeInputUIEvent` is dispatched for them.
- **[R12] Dependencies on open proposals.** → Implementation starts after #208 and #201 (with #211 and #210) are on `main`. Reviewing this proposal doesn't depend on them.

## Migration Plan

Land #210, #211, #201 and #208 first. The copy format change, the `BlocksUI` change and the paste behaviour ship together. Rollback is reverting the change; no stored data depends on the clipboard format.

## Open Questions

- Should a paste over a `BlockIndex` selection replace the selected block? This design inserts after it. Block selection doesn't exist in the UI yet, but #213 makes a caret fall back to a `BlockIndex` when its block is removed, so this path, and copy's whole-block payload for a `BlockIndex`, become reachable without it.
- `caretIndex` keeps old block positions after local block changes until the caret moves. A second paste before the caret update of the first can plan against an index that still resolves but points elsewhere. Is that worth guarding, for example by ignoring a paste while a caret update is pending?
- Should plugins be able to keep their data on paste (an opt-in on the plugin definition)? This design drops all plugin data on paste.
- #208 (Impact) still refers to the closed #191 (`clipboard-paste-plain-and-editorjs`) and says paste hands selections across inputs back to `insertFromPaste`. A review comment on #208 asks for it to point to #214 instead.
