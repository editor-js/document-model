## MODIFIED Requirements

### Requirement: Block-level DOM binding and input translation
The system SHALL provide `DOMBlockToolAdapter`, attached by tools to a contenteditable element for a model data key, which intercepts `beforeinput` events and applies model text-add/remove events back into the DOM. A target range SHALL be treated as crossing blocks when its model `Index` has segments in more than one block, after dropping a last segment that only touches the start of the next input: one that is collapsed at offset 0 of its input, when the range starts at offset 0 of any text input, at least one remaining segment is not collapsed, and no block without text inputs lies between that segment's block and the previous segment's.

For a backward or forward delete type with a collapsed DOM selection, the adapter whose input holds the caret SHALL act, whether or not the reported target range includes that input, and the event SHALL NOT be treated as crossing blocks. When that caret is not at an edge of its input, only the part of the target range inside that input SHALL be removed. A caret anchored on the input element itself, not on a text node, SHALL be read as the offset of the text before it. A range across several inputs of one block SHALL have its text removed from each of them without removing the block, and the caret placed at the start of the range. For every non-formatting input type, removing a selected range SHALL be followed by the type's usual action, if it has one, at the place where the range started. A block's first, last, previous and next text input SHALL be determined with `api.blocks.getTextKeys()`.

Deletions that cross a block boundary — a target range spanning blocks, or a collapsed caret at the start of a block's first text input or the end of its last text input with a delete input type — SHALL be performed by exactly one adapter: through a single `api.blocks.merge()` call when the blocks on both sides have text inputs, after which the adapter SHALL place the caret at the returned junction, or through `api.blocks.delete({ block })` with the neighbouring block's id when that block has no text inputs, after which the adapter SHALL re-set the caret to the same block id, key and offset. Whether a neighbouring block has text inputs SHALL be decided from the model with `api.blocks.getTextKeys()`, not from the inputs registered in the DOM, which stay empty until the block has rendered. Adapters SHALL NOT clip cross-block ranges or join blocks themselves, and every follow-up after `merge()` SHALL address the block id it returns, since the merge may remove the acting adapter's own block.

#### Scenario: Text insertion via beforeinput
- **GIVEN** a `beforeinput` event of type `insertText`, `insertCompositionText`, `insertFromPaste`, `insertFromDrop`, or `insertReplacementText`
- **WHEN** it fires on a bound input
- **THEN** the adapter computes the absolute offset and calls `api.text.insert(...)`, letting the model — not the browser — own the DOM mutation

#### Scenario: Deleting across a cross-input selection
- **GIVEN** a `beforeinput` event of a delete type whose target range starts in one block and ends in another
- **WHEN** it fires
- **THEN** only the adapter whose input contains the range start acts, converting the target range to an `Index` and calling `api.blocks.merge({ index })` once; no adapter calls `api.blocks.delete` or `api.text.remove` for that event, and the caret is placed at the returned junction

#### Scenario: Typing over a cross-block selection
- **GIVEN** a `beforeinput` event of type `insertText`, `insertCompositionText`, `insertFromPaste`, `insertFromDrop` or `insertReplacementText` whose target range spans blocks
- **WHEN** it fires
- **THEN** the adapter owning the range start calls `api.blocks.merge({ index })` and then inserts the data at the returned junction

#### Scenario: Other input types over a cross-block selection
- **GIVEN** a `beforeinput` event of type `deleteByCut`, `deleteByDrag`, `deleteEntireSoftLine` or `insertLineBreak` whose target range spans blocks
- **WHEN** it fires
- **THEN** the adapter owning the range start calls `api.blocks.merge({ index })` and places the caret at the returned junction, and nothing is inserted

#### Scenario: Copying a selection across blocks by dragging
- **GIVEN** a selection spanning two blocks, dragged with the copy modifier (Option on macOS, Ctrl on Windows) to another place in the editor
- **WHEN** the browser fires `insertFromDrop` with a collapsed target range at the drop point
- **THEN** the adapter inserts the dropped text there, does not call `api.blocks.merge()` or `api.text.remove`, and the dragged selection stays unchanged

#### Scenario: Typing over a paragraph selected up to the start of the next block
- **GIVEN** a paragraph "Hello" followed by a header "Title", and a target range from offset 0 of the paragraph to offset 0 of the header, as a triple-click can produce
- **WHEN** an `insertText` `beforeinput` event with "x" fires
- **THEN** the paragraph's text becomes "x", the header is unchanged, and `api.blocks.merge()` is not called

#### Scenario: Deleting the last input of a block selected up to the start of the next block
- **GIVEN** a block with the text inputs "Title" and "Body" followed by a paragraph "After", and a target range from offset 0 of "Body" to offset 0 of the paragraph, as a triple-click on "Body" produces in Chromium and WebKit
- **WHEN** a delete `beforeinput` event fires
- **THEN** "Body" is emptied, both blocks stay, and `api.blocks.merge()` is not called

#### Scenario: Deleting from the middle of a block to the start of the next one
- **GIVEN** a paragraph "Hello" followed by a paragraph "World", and a target range from offset 3 of the first to offset 0 of the second
- **WHEN** a delete `beforeinput` event fires
- **THEN** the adapter calls `api.blocks.merge({ index })` and the blocks are joined into "HelWorld"

#### Scenario: Selection ending in a block without text inputs
- **GIVEN** a target range that starts in a paragraph and ends in a block without text inputs
- **WHEN** a delete `beforeinput` event fires
- **THEN** the selected text is removed from the paragraph and the block without text inputs stays

#### Scenario: Backspace at the start of a block
- **GIVEN** the DOM selection is collapsed at offset 0 of a block's first text input, the input type is `deleteContentBackward`, `deleteWordBackward`, `deleteSoftLineBackward` or `deleteHardLineBackward`, and the previous block has a text input in the model
- **WHEN** the `beforeinput` event fires
- **THEN** the adapter calls `api.blocks.merge({ block })` with its own block and places the caret at the returned junction, regardless of the target range reported by the browser

#### Scenario: Word delete whose target range reaches the previous block
- **GIVEN** the DOM selection is collapsed at offset 0 of a paragraph, and a `deleteWordBackward` event reports a target range lying in or reaching into the previous paragraph
- **WHEN** the `beforeinput` event fires
- **THEN** the adapter of the block holding the caret calls `api.blocks.merge({ block })` with its own block, and no text is removed from the previous paragraph

#### Scenario: Word delete whose target range reaches another input of the block
- **GIVEN** a block with the text inputs "Some title" and "  foo", the DOM selection collapsed at offset 2 of the second, and a `deleteWordBackward` event whose target range starts in the first
- **WHEN** the `beforeinput` event fires
- **THEN** only the two spaces are removed from the second input, and the first is unchanged

#### Scenario: Moving a selection by dragging
- **GIVEN** the paragraphs "111", "222" and "333", and a `deleteByDrag` event for "1|11" to "22|2" that carries a drop at the end of "333"
- **WHEN** the event fires
- **THEN** the dragged text is inserted at the drop point first, then the range is removed with `merge({ index })`, and the caret is placed after the inserted text

#### Scenario: Moving a selection into the rest of its end block
- **GIVEN** the same selection, dropped at the end of "222"
- **WHEN** the event fires
- **THEN** the range is removed with `merge({ index })` first, then the dragged text is inserted into the merged block at the matching position, or at the end of its text if that is shorter, so no text is lost even if the end block's export ignores its input; when the end block has several text inputs, `removeRange({ index })` is called instead of `merge`, so that text dropped into an input its export does not carry is kept

#### Scenario: Dropping where the text can't go
- **GIVEN** a `deleteByDrag` event whose drop is inside the dragged range or outside every text input
- **WHEN** the event fires
- **THEN** the document is unchanged

#### Scenario: Caret anchored on the input element
- **GIVEN** the DOM selection is collapsed on a block's input element after its last child, as `selection.collapse(input, input.childNodes.length)` leaves it
- **WHEN** a `deleteContentBackward` event fires
- **THEN** the caret is treated as being at the end of the text: the last character is removed and the block is not merged into the previous one

#### Scenario: Delete at the end of a block
- **GIVEN** the DOM selection is collapsed at the end of a block's last text input, the input type is the forward counterpart of a backward delete type, and the next block has a text input in the model
- **WHEN** the `beforeinput` event fires
- **THEN** the adapter calls `api.blocks.merge({ block })` with the next block and places the caret at the returned junction

#### Scenario: Delete before a block that has not rendered yet
- **GIVEN** the caret is at the end of a block's last text input, and the next block has persisted text in the model but its `render()` has not finished, so it has no registered inputs
- **WHEN** a forward delete `beforeinput` event fires
- **THEN** the adapter calls `api.blocks.merge({ block })` with the next block and does not call `api.blocks.delete`

#### Scenario: Backspace or Delete next to a block without text inputs
- **GIVEN** the caret is at the start of a block's first text input with a backward delete type, or at the end of its last text input with a forward delete type, and the neighbouring block in that direction has no text input in the model
- **WHEN** the `beforeinput` event fires
- **THEN** the adapter calls `api.blocks.delete({ block })` with that neighbouring block's id, does not call `api.blocks.merge()`, and re-sets the caret to the same block id, key and offset, so that after removing the previous block it is not left one block too far

#### Scenario: Backspace or Delete at the edge of the document
- **GIVEN** the caret is at the start of the first block with a backward delete type, or at the end of the last block with a forward delete type
- **WHEN** the `beforeinput` event fires
- **THEN** the adapter makes no API call that changes the document, and the caret stays where it was

#### Scenario: Selection within one formatted input
- **GIVEN** a target range inside a single text input whose start and end lie in different DOM text nodes because of inline formatting
- **WHEN** a delete `beforeinput` event fires
- **THEN** the range is not treated as crossing blocks and the adapter calls `api.text.remove` for that input

#### Scenario: Selection across inputs of one block
- **GIVEN** a target range spanning two or more text inputs of the same block, including one with an input lying completely inside the range
- **WHEN** a delete `beforeinput` event fires
- **THEN** the block's adapter removes the selected text from each input with `api.text.remove`, calls neither `api.blocks.delete` nor `api.blocks.merge()`, so the block and all its inputs stay, and places the caret at the start of the range

#### Scenario: Acting adapter's block is removed by the merge
- **GIVEN** Backspace at the start of a block merges that block into the previous one, or a cross-block range starting in an empty block makes that block give way
- **WHEN** the adapter that called `api.blocks.merge()` performs its follow-up
- **THEN** the caret placement and any `text.insert`/`blocks.split` address the block id returned by `merge()` and succeed although the acting adapter's own block no longer exists

#### Scenario: Moving between inputs of one block
- **GIVEN** the DOM selection is collapsed at offset 0 of a block's non-first text input with a backward delete type, or at the end of its non-last text input with a forward delete type
- **WHEN** the `beforeinput` event fires
- **THEN** the caret moves to the end of the previous or the start of the next text input of the same block and the document is unchanged

#### Scenario: Splitting a block on Enter
- **GIVEN** the caret is within a bound input
- **WHEN** an `insertParagraph` `beforeinput` event fires
- **THEN** any selected text is removed — through `api.blocks.merge({ index })` when the selection spans blocks — `api.blocks.split` is called at the resulting caret position, and after the next animation frame the caret moves to offset `[0,0]` of the first text input of the next block, whatever that input's key is

#### Scenario: Model-to-DOM text sync
- **GIVEN** a `TextAddedEvent` or `TextRemovedEvent` affects a bound input's data key
- **WHEN** the event is received
- **THEN** the adapter inserts/deletes DOM text nodes at the mapped boundary point, normalizes the node, and updates the caret index to the new position

#### Scenario: Text added while the user is outside the editor
- **GIVEN** the current user has no text caret and the DOM selection is outside the editor, for example in another field on the page
- **WHEN** a `TextAddedEvent` of that user is received, as after a programmatic `merge`
- **THEN** the DOM text is updated, but no caret is set and the focus stays where it is

Implemented in `src/BlockToolAdapter/index.ts`, `src/BlockToolAdapter/types/InputType.ts`.
