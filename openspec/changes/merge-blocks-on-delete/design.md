## Context

v3 renders the whole document inside one `contenteditable` owned by `BlocksUI`. Every `beforeinput` is prevented and re-dispatched as `BeforeInputUIEvent`; **every** block's `DOMBlockToolAdapter` listens and acts on the inputs its target ranges touch. `CaretAdapter` turns the DOM selection into a model `Index`, which is a composite `TextIndex` (one segment per touched input, in document order) when the selection spans inputs. All adapters share one `InputsRegistry`.

Current deletion behaviour (`BlockToolAdapter#handleDeleteInContentEditable`):

- In-input range → `api.text.remove`.
- Cross-block range → each adapter clips the range to its own inputs and removes that slice; adapters whose input lies fully in between call `api.blocks.delete` on their whole block. The first and last blocks stay separate (`@todo support input merging`).
- Collapsed caret at a block boundary (Backspace at start / Delete at end) → the clipped ranges are empty, so nothing happens.

Editor.js v2 had per-block contenteditables and merged only on Backspace/Delete at a boundary: `BlockManager.mergeBlocks(targetBlock, blockToMerge)`, gated by `areBlocksMergeable()` (target has a `merge()` method; different tools need `export`/`import` conversion configs), moving cross-tool content as a plain string.

`BlocksManager` already implements `splitBlock()` and `convertBlock()` purely from `EditorJSModel` primitives, and `BlocksAPI` wraps them with params objects. Merging is the missing inverse of `split`.

## Goals / Non-Goals

**Goals:**

- One operation that merges two neighbouring blocks, usable both for a block boundary (Backspace/Delete, programmatic calls) and for a cross-block range (selection delete, and typing/paste/Enter over a selection).
- All merge rules in core, so the DOM adapter only maps events to calls.
- Exactly one document-changing call per user action (plus the insert/split follow-up when typing or pressing Enter over a selection), all within one browser task.
- Inline formatting survives the merge, including between different tools.
- No new tool option, and no new API besides `BlocksAPI.merge`, its range-removal part `BlocksAPI.removeRange` (Decision 10), and the read-only `BlocksAPI.getTextKeys` needed for the keyboard mapping (Decision 7).

**Non-Goals:**

- Undo grouping. Today `UndoRedoManager` only groups consecutive text inserts/removals in one input, so a merge would be several undo steps, and undoing a block removal currently throws. Both are addressed by the open `undo-group-by-task` change ([#201](https://github.com/editor-js/document-model/pull/201)), which records all events of one browser task as one step. It builds on [#211](https://github.com/editor-js/document-model/pull/211), which builds on [#210](https://github.com/editor-js/document-model/pull/210). This change relies on it and adds nothing to `UndoRedoManager`.
- Selecting non-text neighbours (image, delimiter) on Backspace/Delete — block selection does not exist yet; such neighbours are removed instead (Decision 5).
- A two-step "turn a structured block into plain text first, merge on the next keypress" behaviour, and list-style structural clean-up (removing only `items.0`). Both need a tool-level hook; no tool in this repository needs it yet.
- v2's whitespace/empty-tag special cases (`&nbsp;`, `<b></b>` before the caret) — those stem from v2 reading the DOM; v3 reads the model.
- Word and line deletes at a block boundary. `deleteWordBackward`/`deleteSoftLineBackward`/`deleteHardLineBackward` at offset 0 (and their forward counterparts at the end) do a plain merge here; the expected follow-up also removes the word or line on the other side of the boundary (`Hello world` + `|Foo` → `Hello |Foo`).
- Keeping more than the `export` field. A merge keeps only what the end block's `conversionConfig.export` carries; preserving the end block's other text fields (e.g. a quote's caption), and the tail of a non-exported input that a range ends in, is a follow-up that needs a multi-field export.
- Composition-specific handling. `insertCompositionText` over a cross-block selection follows the general rule in Decision 7, like `insertText`; everything else about composition stays a `@todo`.
- Removing a block without text inputs at the **edge** of a selection. A model `Index` only lists text inputs, so a selection that starts or ends in an image or a delimiter doesn't tell the adapter that the block was selected. Such a block is kept, as today. Between the edges of a range it is removed.
- Multi-client concurrency tests for merges.

## Decisions

### 1. One method, two forms

```ts
interface MergeResult {
  /** Id of the block the content was merged into */
  block: string;
  /** Data key of the text input the content was merged into */
  key: string;
  /** Offset in that input where the merged content starts */
  offset: number;
}

interface BlocksAPI {
  merge(params: { block: number | string; userId?: string | number }): MergeResult;
  merge(params: { index: Index; userId?: string | number }): MergeResult;

  /** Removes a range without joining its edge blocks (Decision 10) */
  removeRange(params: { index: Index; userId?: string | number }): void;

  /** Data keys of the block's text inputs, in the order of its data in the model; [] for a block without text inputs */
  getTextKeys(params: { block: number | string }): string[];
}
```

- **`{ block }`** merges `block` into the block before it. Only neighbouring blocks can be merged — joining distant blocks has no meaningful outcome for the blocks between them — so a single block identifies the pair. Backspace at the start of block `b` is `merge({ block: b })`; Delete at the end of block `b` is `merge({ block: b + 1 })`.
- **`{ index }`** takes a text `Index` that starts in one block and ends in a later one (a composite `TextIndex`, as `CaretAdapter` produces for a cross-block selection). It removes the content inside the range, removes the blocks strictly between, and merges the end block into the start block at the range start.

`{ block }` is defined as `{ index }` over the empty range from the end of the previous block's last text input to the start of `block`'s first text input, so both forms run the same algorithm and cannot drift apart.

*Why `BlocksAPI`:* merging changes which blocks exist, like `split`, `convert` and `delete`. Putting range deletion with block side effects into `TextAPI.remove` would give a text method block-level effects, and a separate `SelectionAPI` method would partly mirror `TextAPI.remove`. A range-accepting `merge` keeps block structure changes in `BlocksAPI`, and `TextAPI.remove` keeps its single-input contract.

*Why one name for both forms:* both collapse everything between two points and join what is left on each side. The range form also removes the text inside the range, which its documentation states up front. "Collapse" was considered and rejected: in DOM and selection terminology a collapsed range is a caret, and collapsing never deletes content; it would also read like folding a block.

*Why a return value:* the junction is the caret position every interactive caller wants, and `merge` computes it anyway. Returning data has precedent (`TextAPI.remove` returns the removed text). `merge` does not place the caret at the junction itself — `BlocksManager` deliberately has no caret/adapter dependency (see its class comment about the `BlocksManager → Adapter → EditorAPI → BlocksAPI → BlocksManager` cycle) — but `BlocksAPI.merge` keeps the caller's caret from being dragged along by the merge's own text events (Decision 8).

*Why `getTextKeys`:* the adapter has to know whether a neighbour has text inputs before choosing between `merge` and `delete` (Decision 7), and the DOM cannot tell it reliably. The existing `getData` needs a key, so nothing on `BlocksAPI` lists a block's text inputs today. `getTextKeys` is the same check `merge` validates with, exposed read-only; it throws for an unknown block, like `getData`.

*No direction:* the end block is always converted into the start block (Decision 3). Backspace at the start of B and Delete at the end of A delete the same boundary, so they give the same result and `merge` needs no direction parameter.

### 2. Algorithm

Let the range start at `(A, keyA, s)` and end at `(B, keyB, e)` with `A < B`: A is the **start block**, the block the range starts in, and B the **end block**, the one it ends in. For `{ block: b }`: `A = b - 1`, `keyA` = last text input of `A`, `s` = its length; `B = b`, `keyB` = first text input of `B`, `e = 0`.

1. **Validate** (Decision 5) before any mutation, **take the ids** of A, B and each block strictly between them (by index range, not by segment, so blocks without text inputs — which produce no segments — are included), and **record whether A is empty** (Decision 4). Every later step addresses its block by id, which the model operations accept, so removing a block can't make a later step act on a shifted index.
2. **Remove the range content in B**: remove `[0, e]` from `keyB` and empty B's other inputs listed in the range.
3. **Remove the blocks strictly between A and B.**
4. **Remove the range content in A**: remove `[s, end]` from `keyA` and empty A's other inputs listed in the range.
5. **If A was empty before the merge** (step 1): remove A; B survives with its id and tool, changed only by step 2. Junction → `(B, keyB, 0)`.
6. **Otherwise convert B into A**: compute B's absorbed content (Decision 3) from B's **current** state, append it into `keyA` at `s` (Decision 6), and remove B. Junction → `(A, keyA, s)`.
7. Return the junction.

Steps 2–4 are the range removal that `removeRange` exposes on its own (Decision 10); `merge` runs the same code, then joins the edges.

`merge` is built only from synchronous model operations — `removeText`, `insertText`, `format`, `unformat`, `removeBlock` — so, when it is called outside a model event dispatch, every event it causes is dispatched before it returns and the document is final when the caller gets the junction. It must not be built on `addBlock` or `convertBlock`, because a new block dispatches its `DataNodeAddedEvent`s from a microtask.

Called from inside a model event listener, `merge` still changes the document at once and returns the right junction, but with #201 its events are queued and delivered after the current dispatch, so neither the "before it returns" guarantee nor keeping the caret (Decision 8) applies there.

The adapter's follow-up insert or `split` runs in the same browser task, so #201 records it and the merge as one undo step: it closes a step with `setTimeout(0)`, after the task and its microtasks.

### 3. The end block is converted into the start block

The start block survives with its id and tool, unless it was already empty (Decision 4); the end block is absorbed. What is absorbed is decided by the end block's tool through its existing `conversionConfig.export`, read from the model after step 2:

| `export` of B's tool | Absorbed content |
|---|---|
| key path (e.g. `'text'`, `'items.0.text'`) | that text input's value **and** inline fragments, from `getBlockTextContent` (key paths and model data keys share the dot notation) |
| function | `exportTextContent(data)` — plain string, no fragments |
| absent | B's first text input, value and fragments, read directly from the model — never through `exportTextContent`, which throws for a tool without `conversionConfig` |

Anything the export does not carry is dropped with B, exactly as `convertBlock` drops it — e.g. a quote whose export is `'text'` loses its caption, as in v2 (keeping it is a Non-Goal). A key path that does not resolve to one of B's text inputs absorbs nothing, consistent with `exportTextContent` returning `''` for a missing key; B is still removed.

`Paragraph` and `@editorjs/header` (on its `v3` branch) both declare `export: 'text'`, so merges between them keep formatting in both directions.

The content is **appended into A's existing input** rather than going through A's `conversionConfig.import`: import produces a whole new data object, while merging extends the input at the junction. So A's tool needs no conversion config, and neither tool can block a merge — `conversionConfig` only refines what is absorbed. This replaces v2's mergeability gate (`merge()` method + `export`/`import` presence): in v3 the join only moves text between text inputs, which accept text with fragments by definition.

*Deviation from v2:* v2 round-tripped cross-tool content through a plain string; here formatting survives whenever B's export is a key path or absent.

**Plugin data.** The surviving block keeps its own per-block plugin data (`plugins`), like its id and tool; the removed block's plugin data goes with it. This holds both when B is absorbed and when an empty A gives way, so an anchor stored on the removed block is lost. `convertBlock` keeps plugin data because it replaces one block with another; a merge has two blocks, and core can't combine data whose meaning only the owning plugin knows.

### 4. Empty blocks give way

A block is **empty** when it has at least one text input and all of them are `''`. If A was empty **before the merge**, A is removed and B is kept (step 5). This gives v2's empty-block behaviour without special cases:

- Backspace at the start of B when the previous block is an empty line → the empty line is removed, B keeps its tool (v2: "should remove previous Block if Caret at the start of the Block and previous Block is empty").
- Delete in an empty block A → A is removed, the next block keeps its tool.

A block that only becomes empty because its content was in the range does **not** give way: the block where the selection starts survives. Select a paragraph "Hello" and a header "World" below it and type "x", and the result is a paragraph "x", the same block that survives when the selection starts one character later. The rule looks only at A's state before the merge, so it is the same for both forms and `{ block }` stays equal to `{ index }` over the empty range.

If A was not empty and B has nothing to absorb (empty, or emptied by step 2), step 6 appends nothing and removes B — Backspace in an empty paragraph removes it, with the junction at the end of the previous block.

### 5. Validation and unmergeable blocks

A block **without text inputs** in the model (image, delimiter, embed — `getTextKeys` returns `[]`) is **unmergeable**: there is nothing to absorb from it and nothing to append into it. `merge` throws, leaving the document unchanged, when:

- `{ block }` does not resolve to a block, or resolves to the first block;
- `{ index }` is not a text index, or does not start and end in different blocks (there is nothing to join in a single-block range; `removeRange` and `TextAPI.remove` cover it);
- a segment of `{ index }` names a block that does not exist, a data key that is not a text input of its block, the same input twice, or a text range outside the input's length;
- the segments of `{ index }` are not ordered by block;
- the end block's tool is not registered, so its export is unknown;
- either block to be joined has no text inputs (for `{ index }` both edges lie in text inputs by construction, so this can only happen with `{ block }`).

All of this is checked in step 1, so a rejected call never leaves a partly changed document. The one failure that can't be checked in advance is an `export` function that throws in step 6: the error is passed on and the changes already made stay.

Blocks without text inputs that lie **strictly between** the edges of a range are not joined, only removed (step 3), so they never make a range merge fail.

On the keyboard, an unmergeable neighbour is **removed** instead of merged: Backspace at the start of a block right after an image, or Delete at the end of a block right before one, deletes the image through the existing `api.blocks.delete({ block: <image id> })` — always with the explicit id, because `delete()` without one deletes the caret's block — and the caret stays at the same block id, key and offset (Decision 8). This is the adapter's mapping (Decision 7), not a `merge` rule: `merge` keeps one meaning — joining two text blocks — and a programmatic caller that merges an image gets an error rather than a silent deletion.

There is no `canMerge`: every failure condition is structural and visible to the caller up front. The DOM adapter never hits them, because it checks the neighbour's text inputs with `getTextKeys` before choosing between `merge` and `delete`.

### 6. Appending with formatting hygiene

`BlockMerger` (Decision 9) gets a private helper (not on `BlocksAPI`):

```ts
appendTextContent(block: BlockIndexOrId, key: DataKey, offset: number, content: { value: string; fragments: InlineFragment[] }, userId): void
```

`merge` calls it with the block's id.

1. If `content.value` is empty, return.
2. `model.insertText(userId, block, key, content.value, offset)`.
3. Normalize the inserted range: `FormattedText.insert` gives inserted text the formats of the previous character, so appending at the end of an input that ends with bold text makes the merged text bold. Read `model.getFragments(block, key, offset, offset + value.length)` and, for every tool found there, `model.unformat(...)` over exactly `[offset, offset + value.length)` — not over the fragment's own bounds, which may start before the junction and would strip formatting from text that was already there.
4. Re-apply each `content.fragments` entry with `model.format(...)` shifted by `offset`.

Fragments of inline tools A's tool does not enable are kept, consistent with `splitBlock`.

### 7. The DOM adapter maps events to calls

`DOMBlockToolAdapter` decides only *which call* an event maps to, from the DOM selection and target range and, for text inputs and neighbours, from the model through the API; every document rule is in `merge`.

**Classifying the target range.** The adapter converts the target range to a model `Index` (`CaretAdapter`'s selection-to-`Index` logic, refactored into a public `CaretAdapter` method that takes any DOM `Range` and returns its `Index` without moving the caret — a `beforeinput` target range is not always the current selection, e.g. drag-and-drop). [#209](https://github.com/editor-js/document-model/pull/209) and [#213](https://github.com/editor-js/document-model/pull/213) build on the same method, so it returns the range as it is; the next-input rule below is a separate `CaretAdapter` method, which the block adapter applies afterwards. The range **crosses blocks** when its segments belong to more than one block. The `isCrossInputSelection` flag on `BeforeInputUIEvent` is not used for this: `BlocksUI` computes it as `startContainer !== endContainer`, which is also true inside a single input with formatting, because start and end land in different text nodes. The existing `insertParagraph` check on that flag moves to the same `Index`-based test.

**A range ending at the start of the next input.** A triple-click (in Chromium and WebKit), or a drag down to the next line, can end at offset 0 of the input *after* the selected text, in the same block or in the next one. The user sees one selected paragraph, but the range can reach into the next block, and merging would pull that block in: typing over a triple-clicked paragraph would append the header below it. So the last segment is dropped when all of these hold:

- it is collapsed at offset 0 of its input;
- the range starts at offset 0 of any text input, not only its block's first: a triple-click on the last input of a block reaches into the next block too;
- at least one of the remaining segments is not collapsed;
- no block without text inputs lies between that segment's block and the one before it in the `Index` (dropping it would leave such a block behind).

What remains is handled like any other range: within one block, or across blocks when several blocks were selected. A range that starts in the middle of an input is never shortened, so deleting from "Hel|lo" to the start of the next block still joins the two, and neither is a range that covers only a boundary between inputs. The rule is a public method, `CaretAdapter.dropNextInputStart`, because [#209](https://github.com/editor-js/document-model/pull/209) needs the same one for key events.

**Order of the checks.** The first one that matches decides:

1. Formatting types (`format*`) are not affected by this change.
2. A backward or forward delete type while the **DOM selection is collapsed**: the boundary rows if the caret is at such an edge; otherwise the target range, limited to the caret's input. The cross-block row is never used, even if the reported target range crosses blocks.
3. Otherwise the target range decides, after the next-input rule.

| `beforeinput` | Call |
|---|---|
| backward delete type, collapsed at offset 0 of the block's first text input | previous block has a text input → `merge({ block: current })`, caret → junction; previous block has none → `api.blocks.delete({ block: <previous id> })`, caret re-set to the same block id, key and offset; no previous block → no-op |
| forward delete type, collapsed at the end of the block's last text input | next block has a text input → `merge({ block: next })`, caret → junction; next block has none → `api.blocks.delete({ block: <next id> })`, caret re-set to the same block id, key and offset; no next block → no-op |
| backward/forward delete type, collapsed at an edge between two inputs of the same block | caret moves to the end of the previous / start of the next input; no document change |
| any type, range crossing blocks | adapter owning the range start: `merge({ index })`, caret → junction, then the type's usual action at the junction |
| any type, range across several inputs of one block | the block's adapter: `api.text.remove` for each input, the block always stays, caret → start of the range, then the type's usual action there |
| anything within one input | unchanged (`api.text.remove` / `insert` / `split`) |

The **usual action** is what the adapter does today once the selected text is gone: `api.text.insert` for `insertText`, `insertCompositionText`, `insertFromPaste`, `insertFromDrop` and `insertReplacementText`; `api.blocks.split` for `insertParagraph`; nothing for every delete type (`deleteByCut`, `deleteByDrag` and `deleteEntireSoftLine` included) and for `insertLineBreak`, which has no handling yet. So no type over a cross-block selection becomes a no-op.

**Dragging a selection.** The browser fires `deleteByDrag` only when a drag *moves* the selection: it removes the source, then fires `insertFromDrop` at the drop point. A drag that *copies* (holding Option on macOS, Ctrl on Windows) fires only `insertFromDrop`, at a collapsed drop point, so nothing is removed and nothing is merged. Moving a selection across blocks removes it and joins its edge blocks, as cutting it does, and then inserts its text at the drop point. This is how drag works on `main` today too: every non-formatting type with a selection deletes it first, `deleteByDrag` included, and a copy doesn't delete the source.

The insert can't wait for `insertFromDrop` when the drag moves text. Safari takes that event's target from the current selection, which is the junction by then. Chrome and Firefox keep the drop point as a DOM range, which the merge detaches when the text was dropped into the end block, so the text would be lost. So `BlocksUI` takes the drop position and text from the native `drop` event, passes them with `deleteByDrag`, and doesn't pass on the `insertFromDrop` that follows. The adapter inserts the text at the drop point **first** and then removes the range, shifted if the text went in before it in the same input. No position has to be mapped through the merge then. Three exceptions:

- a drop inside the dragged range, or outside every text input, changes nothing;
- a drop into an end block with one text input is inserted **after** the merge, as far from the junction as it was from the end of the range, but not past the end of the merged text. Inserted before it, the text would be lost if the end block's tool has an export function that ignores its input;
- a drop into an end block with several text inputs uses `removeRange` instead of `merge`: a merge keeps only what the end block exports, which may not be the input the text went into.

Three things change for a range across inputs of **one** block. Today an input strictly between the range's edges calls `api.blocks.delete` on its own block, so a delete across three or more inputs removes the whole block. And each input sets the caret as it removes its text, so the caret ends up in the last one instead of at the start of the range. Finally, Enter only removes the text today, and now also splits the block at the start of the range, as it does within one input. After a split, the caret goes to the new block's first text input. The key that was split can't be reused: the new block may be of the default tool, or have its inputs renumbered.

Backward types are `deleteContentBackward`, `deleteWordBackward`, `deleteSoftLineBackward`, `deleteHardLineBackward`; forward types are their `Forward` counterparts. Boundary detection uses the collapsed DOM selection and the input type, **not** the browser's target range, because browsers disagree on the target range they report for Backspace at the start of a block. Adapters must therefore check the DOM selection **before** filtering inputs by target range (`#findInputsByRanges`): every block's adapter receives the event, and the one whose input holds the caret acts, even if the reported target range doesn't include that input.

Neighbours are found with `api.blocks.getIdByIndex`, and whether they have text inputs with `api.blocks.getTextKeys` — from the model, **not** `InputsRegistry.getBlockInputs`. Blocks render asynchronously (`BlockRenderer` awaits the tool's `render()`), and a block's inputs are registered only once its tool attaches them, so an empty registry entry can mean "not rendered yet". Deciding from the registry would turn Delete before a still-rendering paragraph into deleting that paragraph and its persisted text. The adapter's own first, last, previous and next input come from `getTextKeys` too, not from the order in which the tool attached its inputs, so the adapter and `merge` always agree on which input is first or last. This is the order of the block's saved data; see Risks.

**Only one adapter acts per event**: the one owning the range start (or the caret). The per-adapter clipping of *cross-block* ranges and the "middle block → `api.blocks.delete`" path in `#handleDeleteInContentEditable` are removed, together with the `@todo support input merging`; per-input clipping within one block stays.

**The acting adapter may lose its own block.** Backspace at the start of B removes B; a range starting in an empty block A removes A. Either way the adapter handling the event is destroyed by the merge it called. Every follow-up — caret placement, `text.insert`, `blocks.split` — therefore addresses `MergeResult.block` and goes through shared services (`CaretAdapter`, the API), never `this.blockId` or the adapter's own inputs.

### 8. Caret

Two existing behaviours would move the caret wrongly around a merge or a neighbour removal:

- **Adapter-driven caret updates.** `appendTextContent` calls `insertText`, whose `TextAddedEvent` carries the merge's `userId`. The DOM adapter's model-to-DOM sync moves that user's caret to the end of the inserted text (`BlockToolAdapter#handleModelUpdateForContentEditableElement`) — so a programmatic `merge` would pull the local caret into the merged input even when it was in a block the merge never touched.
- **Local block removal does not shift the local caret.** `EditorJSModel` adjusts the caret only for remote changes (`#updateUserCaretByRemoteChange`). After a local `removeBlock` of a block before the caret, the caret's `blockIndex` points one block too far. [#213](https://github.com/editor-js/document-model/pull/213) changes this by tying carets to blocks; until it lands the adapter has to do it, and afterwards doing so is harmless.

**`merge` keeps the caret.** Before the first change, `BlockMerger.merge` reads the caret of `userId` from the model and records the block id of each of its segments. This has to happen before the first mutation: the merge may remove the caret's block, and with #213 such a caret has no index any more. After the merge it re-sets that caret:

- to the same block ids, keys and offsets, with indexes re-resolved, when the caret lies in blocks the merge does not change, or in A at or before the junction while A survives;
- to the junction otherwise — when it was in a removed block, in removed content, or in B (whose content moved or shifted);
- not at all when the user has no caret. The DOM adapter doesn't give them one either: it skips the caret update for the current user's own text events while they have no text caret and the DOM selection is outside the editor, so the focus stays where it is.

This lives in `BlockMerger`, next to the merge itself, so the snapshot and the restore can't be separated from it. It needs only the model, so it adds no Adapter dependency. It is scoped to `merge` and `removeRange` (Decision 10) on purpose: the same model-to-DOM caret update is what places the caret after typing and after undo/redo, so suppressing it in the adapter in general would break those.

**The adapter re-sets the caret after removing a neighbour.** After `api.blocks.delete({ block: <neighbour id> })` (Decision 7), the adapter sets the caret explicitly to the same block id, key and offset it had before, resolving the block's index after the deletion. After `merge` it sets it to the junction, as before.

### 9. Merging lives in its own component

Merging is implemented in a new core component, `BlockMerger` (`packages/core/src/components/BlockMerger.ts`), not in `BlocksManager`. It is injectable and takes the model, `ToolsManager` and the config, like `BlocksManager`, and owns `merge` and `removeRange`, which the `BlocksAPI` methods of the same names delegate to.

`getTextKeys` stays in `BlocksManager`, next to its other block reads (`getToolByIndex`, `getPluginData`): it is a general read of a block's text inputs, used by the DOM adapter for input order and by #214's paste for placement, not only for merging. `BlockMerger`'s planning reads the model directly and doesn't call it.

*Why a separate class:* the merge is one self-contained unit — validation and planning of both forms, the absorbed content, appending without formatting bleed, and keeping the caret — that shares no state or helpers with the rest of `BlocksManager`, and would roughly double its size. Keeping it apart leaves `BlocksManager` with block lifecycle operations only and puts the whole merge, from caret snapshot to restore, in one place.

*Why the caret logic is not in `BlocksAPI`:* `BlocksManager` must stay free of anything that depends on Adapters, to avoid the `BlocksManager → Adapter → EditorAPI → BlocksAPI → BlocksManager` cycle. Keeping the caret needs only the model, so `BlockMerger` can hold it without that risk, and `BlocksAPI.merge` stays a thin wrapper like `split` and `convert`.

*Why `removeRange` is here too:* it is the first part of `merge` and shares its validation, planning and caret snapshot.

*Not split further:* the append helper is general enough for #214's paste to reuse, but it stays private until a second caller needs it.

### 10. Removing a range without joining its edges

`removeRange({ index, userId? })` is steps 1–4 of `merge({ index })` on their own: validate, remove the text inside the range from both edge blocks, and remove the blocks strictly between them. It returns nothing, and it never joins or removes an edge block, even one that ends up empty or was empty before.

*Why it is public:* block content pasted over a selection across blocks ([#214](https://github.com/editor-js/document-model/pull/214)) has to clear the selection but keep both edge blocks, because the pasted blocks go between them. `merge` can't be used for that: it converts the end block into the start block and drops what the export doesn't carry. Without this method the plugin would repeat the removal through `text.remove` and `blocks.delete`, without the up-front validation of the whole range.

- **Empty edge blocks are the caller's decision.** Whether an emptied block should go depends on what is put in its place (paste removes an empty default block, `merge` removes a start block that was empty beforehand), so `removeRange` doesn't guess. `merge` records whether the start block was empty before it removes anything (Decision 4).
- **A range within one block is accepted.** `merge` rejects one because there is nothing to join; here the range is simply removed, from one input or several, and the block stays.
- **Validation** is the same as for `merge({ index })`, minus what only joining needs: different start and end blocks, and a registered tool for the end block. A rejected call leaves the document unchanged.

**Caret.** `removeRange` has the problems Decision 8 describes, so it keeps the caret too, in the same way: recorded by block id before the first change, re-set after the last. Both edge blocks survive, so the rule is finer than for `merge`. The caret stays with the text around it: in place when nothing before it in its input was removed, moved back by the removed length when it was after the range in the end input. When its text or block was removed, or it is a selection reaching into the removed text, it is put at the range start.

## Risks / Trade-offs

- **Browser differences around boundary events** → boundary detection relies on the collapsed DOM selection and the input type, not on the reported target range; covered by Playwright e2e on chromium and webkit (the browsers the e2e project runs).
- **Caret races with adapter-side caret updates.** The adapter's model-to-DOM text sync moves the caret after `TextAddedEvent`. `BlocksAPI.merge` re-sets the caret after the merge's events (Decision 8), and the adapter sets it to the junction after `merge` returns, so the intended write is always last. E2e tests, which run the real DOM adapters, assert that a caret in an untouched block stays put, that it lands at the junction on the keyboard, and that a user without a caret isn't given one.
- **Unrendered neighbours.** Choosing between `merge` and `delete` from the model means a neighbour that has not finished rendering is merged like any text block; the pending render of a merged or removed neighbour is dropped. `BlockRenderer` doesn't dispatch `BlockRemovedCoreEvent` for it, because the UI never got that block and removes blocks by index, so it would remove another one. For the same reason the indexes it sends for other blocks count only the blocks the UI has: with a block still rendering or failed to render above, the model's index would point at the wrong element.
- **Formatting bleed at the junction** → explicit unformat-then-reformat step (Decision 6), covered by a test that merges into an input ending with a formatted run.
- **Content outside the export is dropped.** A range ending in a quote's caption, or Backspace into a quote with a caption, drops what the quote's export does not carry. Same rule as `convert`, and v2's behaviour; worth stating in the `merge` docs. Acceptable for this change; a multi-field export is the follow-up (Non-Goals).
- **Export functions lose formatting.** Tools that want formatting to survive a merge should use a key path. Documented on `conversionConfig.export`.
- **Behaviour change for cross-block selections:** delete/type/paste/Enter now join the edge blocks. Intended, but it changes what current users of the playground see.
- **Collaboration/OT:** only existing operations are emitted, so no new transform support is needed; concurrent edits during a merge go through the existing machinery but are not specifically tested here.
- **Undo depends on `undo-group-by-task`.** Until [#201](https://github.com/editor-js/document-model/pull/201) lands (after #210 and #211), a merge is several undo steps and undoing its block removal throws. Undo tests for merging belong in that change or after it lands; this change only asserts that all of a merge's events are emitted before `merge` returns.
- **Undo brings removed text back without its formatting.** #201 (its R7) re-inserts removed text as plain text, so undoing a delete over a cross-block range restores the selected part of the edge blocks unformatted. The same is true for any text removal today; fixing it is a follow-up of #201.
- **Input order is the order of the saved data.** In a block with several inputs, first and last mean first and last in `getTextKeys`. If that differs from the order on screen (a tool rendering its inputs in another order, or storage that reorders keys), Backspace/Delete at an edge can move the caret to an unexpected input, or not merge. `split` already relies on the same order. → Tools should save text inputs in the order they render them; documented in `docs/input-handling.md`. Tools with one input, such as `Paragraph` and `@editorjs/header`, aren't affected.
- **Paste trims selections slightly differently.** The clipboard plugin ([#214](https://github.com/editor-js/document-model/pull/214)) also drops a collapsed segment at the start of a selection, and one at the end wherever the selection starts, so pasting and typing over such a selection can differ. → Align #214 with the next-input rule (Decision 7).
- **Removing non-text neighbours is immediate.** Backspace after an image deletes the image with no intermediate "selected" state. Accepted until block selection exists; the adapter mapping is the only place to change then.

## Open Questions

None.
