## MODIFIED Requirements

### Requirement: Blocks holder rendering and input capture
The system SHALL provide `BlocksUI`, which renders the contenteditable blocks holder, adds/removes block wrappers on `core:BlockAdded`/`core:BlockRemoved`, captures native `beforeinput` and remaps it into a normalized `BeforeInputUIEvent`, delegates native `keydown` as a `KeydownUIEvent` so plugins can claim keyboard shortcuts, handles undo/redo keyboard shortcuts for keys no plugin claimed, and dispatches block selection events.

`BlocksUI` SHALL expose which block it treats as selected through its public API, as `api.plugins.blocksUI`, answering with the block's wrapper element and the position that block holds at the moment of asking. Selection reaches other plugins as a one-shot event, and one that ignores an announcement on purpose -- as the toolbar and the settings menu both do while a popover holds them -- has no other way to find out what it missed. The answer SHALL be nothing when no block has been reported, or when the block that was has since been removed, so that a caller is never handed a wrapper that has left the document. This is the UI's own notion of selection, not the model's, which `core:selection-changed` carries.

Selection SHALL be dispatched both when the pointer enters a block and when the caret moves into one. Pointer entry alone leaves every control that acts on "the selected block" inert for a user who never moves a mouse, and the toolbar carries such controls. The caret is read from the document selection rather than from the editor's own caret state, which is cleared as soon as focus leaves the editable -- which is what reaching for a toolbar control does.

Only caret movement SHALL be filtered for repeats, because `selectionchange` fires for every keystroke and most of those stay inside one block. Pointer entry SHALL always be dispatched: `mouseenter` only fires on actually crossing into a block, so there is nothing repeated to suppress, and a listener that ignored the previous announcement -- as the toolbar and the settings menu both do while the menu is open -- must still be told when the pointer comes back to a block it was last told about.

A repeat SHALL mean the same block at the same position, and either differing SHALL be dispatched. Adding or removing a block shifts the positions below it without the selection having moved, which makes each half necessary on its own: recognising the repeat by position alone lets the next block to land on that number read as already reported, so the caret arriving there is announced to nobody; recognising it by block alone hides that the block moved on the page, which the toolbar follows off this event and nothing else.

When text is dropped in the blocks holder and the browser fires `deleteByDrag` for it, `BlocksUI` SHALL dispatch the `BeforeInputUIEvent` with `drop`: the text position under the pointer and the dragged plain text, both taken from the native `drop` event. It SHALL then not dispatch the `insertFromDrop` that follows, because browsers report a wrong position for it, or lose it, once the removal has changed the document. A drop that removes nothing SHALL be dispatched as `insertFromDrop`, as before.

#### Scenario: Asking which block is selected
- **GIVEN** a block has been reported as selected, and a block has since been inserted above it
- **WHEN** a plugin asks `api.plugins.blocksUI` for the selected block
- **THEN** it is given that same block and the position it holds now, not the one it held when it was reported

#### Scenario: Asking before anything is selected, or after it is gone
- **GIVEN** no block has been reported as selected, or the one that was has been removed
- **WHEN** a plugin asks for the selected block
- **THEN** it is given nothing, rather than a wrapper that is no longer in the document

#### Scenario: Inserting a block wrapper at an index
- **GIVEN** a `BlockAddedCoreEvent` with a valid index
- **WHEN** `BlocksUI` processes it
- **THEN** the block element is wrapped and inserted at that position in the blocks holder, or appended if the index is beyond the current list

#### Scenario: Rejecting an invalid block index
- **GIVEN** a `BlockAddedCoreEvent`/`BlockRemovedCoreEvent` with an out-of-bounds index
- **WHEN** `BlocksUI` processes it
- **THEN** it throws an "Index out of bounds" error

#### Scenario: Hovering a block dispatches selection
- **GIVEN** the pointer enters a rendered block element
- **WHEN** the `mouseenter` event fires
- **THEN** `BlocksUI` dispatches a `BlockSelectedUIEvent` carrying the block and its index

#### Scenario: The caret moving into a block dispatches selection
- **GIVEN** the caret is placed in a rendered block, by click or by keyboard
- **WHEN** the document selection changes to a position inside that block
- **THEN** `BlocksUI` dispatches a `BlockSelectedUIEvent` carrying the block and its index, so a keyboard-only user has a selected block without ever moving the pointer

#### Scenario: Re-entering the block that was last reported
- **GIVEN** the pointer was last reported as entering a block, and the menu that was open at the time has since been dismissed
- **WHEN** the pointer enters that same block again
- **THEN** `BlockSelectedUIEvent` is dispatched again, because anything that ignored the first announcement would otherwise keep acting on an older block

#### Scenario: A different block lands on the reported position
- **GIVEN** the caret was reported in a block, and a block above it is then removed, so the block below takes the position the caret's block held
- **WHEN** the caret moves into that block
- **THEN** `BlockSelectedUIEvent` is dispatched, because it is a different block however its position compares

#### Scenario: A block is added above the caret
- **GIVEN** the caret is in a block, and a block is inserted above it, pushing it down the page
- **WHEN** the caret moves within that same block
- **THEN** `BlockSelectedUIEvent` is dispatched with its new position, because the toolbar tracks where the block is from this event alone

#### Scenario: The caret staying in one block dispatches nothing
- **GIVEN** the caret is already in a block
- **WHEN** it moves within that same block, as it does on every keystroke
- **THEN** no further `BlockSelectedUIEvent` is dispatched

#### Scenario: A selection outside every block dispatches nothing
- **GIVEN** the document selection moves to a node that is in no block
- **WHEN** the selection change is handled
- **THEN** no `BlockSelectedUIEvent` is dispatched, and the last reported selection stands

#### Scenario: Normalizing beforeinput
- **GIVEN** a native `beforeinput` event fires on the blocks holder
- **WHEN** `BlocksUI` intercepts it
- **THEN** the default action is prevented and a `BeforeInputUIEvent` is dispatched carrying `data`, `inputType`, `isComposing`, and `targetRanges`, distinguishing native-input vs. contenteditable sources and cross-input selections

#### Scenario: Delegating native keydown events
- **GIVEN** a native `keydown` event fires on the blocks holder
- **WHEN** `BlocksUI` intercepts it
- **THEN** it dispatches a `KeydownUIEvent` on the `EventBus` carrying the native event as `nativeEvent`, before any of its own key handling

#### Scenario: A plugin claims a keyboard shortcut
- **GIVEN** a plugin listening for `KeydownUIEvent` calls `preventDefault()` on the native event
- **WHEN** the dispatch returns
- **THEN** `BlocksUI` performs no further handling for that key, so a plugin-registered shortcut takes precedence over the built-in handling

#### Scenario: Undo/redo keyboard shortcuts
- **GIVEN** the blocks holder has focus and no plugin claimed the key
- **WHEN** Cmd/Ctrl+Z is pressed
- **THEN** `api.document.undo()` is called with the default action prevented; if Shift is also held, `api.document.redo()` is called instead

#### Scenario: Delegating native copy events
- **GIVEN** a native `copy` event fires on the blocks holder
- **WHEN** `BlocksUI` intercepts it
- **THEN** it dispatches a `CopyUIEvent` on the `EventBus` carrying the native event as `nativeEvent`, without calling `preventDefault` itself

#### Scenario: Destroying the blocks UI
- **GIVEN** `BlocksUI` has rendered the blocks holder
- **WHEN** `destroy()` is called
- **THEN** the `beforeinput`, `keydown` and `copy` listeners are removed from the blocks holder, so native events on it no longer dispatch `BeforeInputUIEvent`, `KeydownUIEvent` or `CopyUIEvent`, the `selectionchange` listener is removed from the document, and the blocks holder is detached from the DOM

#### Scenario: Moving text by dragging
- **GIVEN** the user drags a selection and drops it elsewhere in the blocks holder
- **WHEN** the browser fires `drop`, `deleteByDrag` and `insertFromDrop`
- **THEN** one `BeforeInputUIEvent` is dispatched, for `deleteByDrag`, carrying the drop position and the dragged text

#### Scenario: Copying text by dragging
- **GIVEN** the user drops text without moving it, holding the copy modifier or dragging from outside the editor
- **WHEN** the browser fires `drop` and `insertFromDrop`
- **THEN** a `BeforeInputUIEvent` is dispatched for `insertFromDrop`, without `drop`

Implemented in `src/Blocks/Blocks.ts`, `src/Blocks/events/*`, validated by `src/Blocks/Blocks.spec.ts`.
