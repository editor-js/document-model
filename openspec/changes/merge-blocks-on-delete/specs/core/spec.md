## MODIFIED Requirements

### Requirement: EditorAPI surface
The system SHALL expose an `EditorAPI` aggregating `BlocksAPI` (insert/insertMany/delete/move/render/clear/getBlocksCount/getIndexById/getIdByIndex/getToolByIndex/getData/createData/removeData/updateValue/getPluginData/updatePluginData/split/convert/merge/removeRange/getTextKeys), `SelectionAPI` (applyInlineTool, selectedBlocks), `DocumentAPI` (serialized data, onUpdate, insertData/removeData/modifyData, undo/redo), and `TextAPI` (insert/remove/format/unformat/getFragments/get) to tools, plugins, and adapters.

`BlocksAPI` SHALL offer a reader for a single block's tool name, so that a caller needing one scalar about one block does not reach for `DocumentAPI.data` — which serializes every block, every text node and every inline fragment tree in the document, and would do so on each open of a menu.

#### Scenario: Deleting with no block selected
- **GIVEN** no block is currently selected/no caret is set
- **WHEN** `BlocksAPI.delete()` or `move()` is called without an explicit index
- **THEN** it throws an error ("No block selected to delete" / "No block selected to move")

#### Scenario: Splitting or converting with an unknown tool
- **GIVEN** a `splitBlock`/`convertBlock` call references a `dataKey` that doesn't exist, or a source/target tool that isn't registered
- **WHEN** the operation is attempted
- **THEN** it throws an error identifying the missing key or tool

#### Scenario: Inserting a block with plugin data
- **GIVEN** `BlocksAPI.insert` is called with both `data` and `plugins: { anchors: { id: 'intro' } }`
- **WHEN** the block is added to the model
- **THEN** the serialized block carries both its tool data and that plugin data, each under its own key

#### Scenario: Reading a block's tool name
- **GIVEN** a document whose block at index 1 was inserted with tool `header`
- **WHEN** `BlocksAPI.getToolByIndex(1)` is called
- **THEN** it returns `"header"`

#### Scenario: Reading the tool name of a block that is not there
- **GIVEN** an index outside the document, or a negative one
- **WHEN** `BlocksAPI.getToolByIndex` is called with it
- **THEN** it returns `undefined` rather than throwing, matching `getIdByIndex`

Implemented in `src/api/index.ts`, `src/api/BlocksAPI.ts`, `src/api/SelectionAPI.ts`, `src/api/DocumentAPI/DocumentAPI.ts`, `src/api/TextAPI.ts`, `src/components/BlockManager.ts`, validated by co-located `.spec.ts`/`.integration.spec.ts` files.

### Requirement: Block rendering lifecycle
The system SHALL provide `BlockRenderer`, which listens for model `BlockAddedEvent`/`BlockRemovedEvent`, creates a `BlockToolAdapter` per block, instantiates and renders the corresponding tool, and dispatches `BlockAddedCoreEvent`/`BlockRemovedCoreEvent`. `BlockRenderer` SHALL keep the tool instance of each rendered block, keyed by block id, and SHALL call that instance's optional `destroy()` exactly once, either when the block is removed or when the editor is destroyed. It SHALL dispatch `BlockRemovedCoreEvent` only for a block it has dispatched `BlockAddedCoreEvent` for, because the UI removes blocks by index. The index in both events SHALL count only the blocks dispatched to the UI, not the ones still rendering or failed to render.

#### Scenario: Malformed or unknown block events
- **GIVEN** a block event with an undefined index, or referencing a tool name that isn't registered
- **WHEN** `BlockRenderer` processes the event
- **THEN** it throws `[BlockRenderer] Block index should be defined...` or `[BlockRenderer] Block Tool <name> not found` respectively

#### Scenario: Tool render failure is logged, not thrown
- **GIVEN** a tool's `render()` method returns a rejected promise
- **WHEN** `BlockRenderer` renders that block
- **THEN** the rejection is logged rather than propagated as an uncaught error

#### Scenario: Removing a block destroys its tool instance
- **GIVEN** a rendered block whose tool instance implements `destroy()`
- **WHEN** the model emits `BlockRemovedEvent` for that block
- **THEN** the tool instance's `destroy()` is called, the block's adapter is destroyed, and `BlockRemovedCoreEvent` is dispatched

#### Scenario: Removing a block that has not rendered
- **GIVEN** a block whose tool's `render()` is still pending or has failed
- **WHEN** the model emits `BlockRemovedEvent` for that block
- **THEN** its tool instance and adapter are destroyed, and no `BlockRemovedCoreEvent` is dispatched, so the UI keeps the block after it

#### Scenario: Block positions sent to the UI while another block has not rendered
- **GIVEN** the rendered blocks A, B and C, and a block between A and B whose tool's `render()` is still pending or has failed
- **WHEN** B is removed, or a block is added after it
- **THEN** the index in `BlockRemovedCoreEvent` or `BlockAddedCoreEvent` counts only the rendered blocks before it, so the UI changes the right position

#### Scenario: Destroying the renderer releases every remaining block
- **GIVEN** several rendered blocks
- **WHEN** `BlockRenderer.destroy()` is called
- **THEN** each remaining tool instance's `destroy()` is called, each remaining block's adapter is destroyed, no `BlockRemovedCoreEvent` is dispatched, and the renderer stops listening to model events

#### Scenario: A block that finishes rendering after it was released
- **GIVEN** a block tool's `render()` is still pending when its block is removed (or removed and added again, as a move does), or when `BlockRenderer.destroy()` is called
- **WHEN** `render()` settles
- **THEN** no `BlockAddedCoreEvent` is dispatched for that instance, and the instance and its adapter are still destroyed; only the render of the instance currently tracked for the block is dispatched

#### Scenario: A block adapter fails to destroy
- **GIVEN** several rendered blocks, one of whose adapters throws when destroyed
- **WHEN** `BlockRenderer.destroy()` is called
- **THEN** the error is logged with `console.error`, and every other block's tool instance and adapter are still destroyed

Implemented in `src/components/BlockRenderer.ts`, validated by its co-located `.spec.ts`.

## ADDED Requirements

### Requirement: Block merging
The system SHALL provide `BlocksAPI.merge()`, backed by the core `BlockMerger` component, accepting either `{ block, userId? }` or `{ index, userId? }`:

- `{ block }` SHALL merge the given block into the block immediately before it.
- `{ index }` SHALL accept a text `Index` that starts in one block and ends in a later block; it SHALL remove the content inside the range, remove every block strictly between the two, and merge the end block into the start block at the range start. `{ block }` SHALL behave exactly as `{ index }` over the empty range from the end of the previous block's last text input to the start of the given block's first text input.

Merging SHALL keep the start block with its id and tool and convert the end block into it: the end block's content selected by its tool's `conversionConfig.export` — the text input at that key path with its inline fragments when it is a key path, the export function's plain-string result when it is a function, or its first text input with its inline fragments, read from the model without calling `exportTextContent`, when it is absent — SHALL be appended to the start block's text input at the junction (the last text input for `{ block }`, the range's start input for `{ index }`), and the end block SHALL be removed. Appended text SHALL NOT inherit formatting from the text before the junction. When the start block had text inputs but no text in any of them before the merge, the start block SHALL be removed instead and the end block kept with its id and tool; a start block whose text is only removed by the merge itself SHALL be kept. The surviving block SHALL keep its own plugin data, and the removed block's plugin data SHALL be dropped. A block without text inputs SHALL be unmergeable. A `conversionConfig.export` key path that does not resolve to a text input of the end block SHALL absorb nothing, the end block still being removed.

The blocks involved SHALL be resolved to their ids before the first mutation, and each later mutation SHALL address its block by id, so that removing a block does not make a later step act on a shifted index.

`merge()` SHALL return the junction `{ block, key, offset }` — the id of the surviving block, the data key and the offset where the merged content starts. It SHALL NOT let its own text events move the caret of `userId`: a caret lying in blocks the merge does not change, or in the start block at or before the junction when the start block survives the merge, SHALL be left at the same block ids, keys and offsets; any other caret of that user, including one in an empty start block that gives way, SHALL be placed at the junction. `merge()` SHALL throw, leaving the document unchanged, when `{ block }` does not resolve to a block or resolves to the first block, when `{ index }` is not a text index, does not start and end in different blocks, has segments not ordered by block, or has a segment naming a block that does not exist, a data key that is not a text input of its block, an input already named by another segment, or a text range outside the input's length, when the end block's tool is not registered, or when either block to be joined has no text inputs. Blocks without text inputs lying strictly between the edges of `{ index }` SHALL be removed and SHALL NOT make the call throw. `merge()` SHALL be composed of synchronous model operations only, so that, unless it is called while the model is dispatching an event, every event it causes is dispatched before it returns. These checks SHALL be made before the first mutation; an error thrown by an export function is passed on without reverting the changes already made.

The system SHALL provide `BlocksAPI.getTextKeys({ block })`, returning the data keys of the block's text inputs in the order of the block's data in the model, or an empty array for a block without text inputs, and throwing for an unknown block.

#### Scenario: Merging a paragraph into the previous paragraph
- **GIVEN** two paragraphs "First" and "Second"
- **WHEN** `merge({ block: 1 })` is called
- **THEN** the document holds one paragraph "FirstSecond" with the start block's id, and the result is `{ block: <start block id>, key: 'text', offset: 5 }`

#### Scenario: Merging blocks of different tools
- **GIVEN** a header "Title" followed by a paragraph "Body" containing a bold range, the paragraph's `conversionConfig.export` being `'text'`
- **WHEN** `merge({ block: <paragraph id> })` is called
- **THEN** the header's text becomes "TitleBody" with the bold range re-applied shifted by 5, the paragraph is removed, and the header keeps its tool

#### Scenario: End block exports through a function
- **GIVEN** the end block's tool declares `conversionConfig.export` as a function
- **WHEN** the block is merged
- **THEN** the function's string result is appended without inline fragments

#### Scenario: End block without conversion config
- **GIVEN** the end block's tool declares no `conversionConfig`
- **WHEN** the block is merged
- **THEN** its first text input, with its inline fragments, is appended, `exportTextContent` is not called, and the merge does not throw

#### Scenario: Content outside the export is dropped
- **GIVEN** the end block has a second, non-empty text input that its export key path does not point to
- **WHEN** the block is merged
- **THEN** only the exported input is appended and the block is removed together with its other input

#### Scenario: Formatting before the junction does not spread
- **GIVEN** the start block's text input ends with an italic run
- **WHEN** an unformatted block is merged into it
- **THEN** the appended text carries no italic formatting

#### Scenario: Formatting before the junction is kept
- **GIVEN** the start block's text input ends with a bold run that starts before the junction
- **WHEN** a block is merged into it
- **THEN** the text before the junction stays bold up to the junction and the appended text is not bold

#### Scenario: Previous block is empty
- **GIVEN** an empty paragraph followed by a header "Title"
- **WHEN** `merge({ block: <header id> })` is called
- **THEN** the empty paragraph is removed, the header keeps its id, tool and text, and the result points at offset 0 of the header's text input

#### Scenario: Merged block is empty
- **GIVEN** a paragraph "First" followed by an empty paragraph
- **WHEN** `merge({ block: 1 })` is called
- **THEN** the empty paragraph is removed, the first paragraph is unchanged, and the result points at offset 5 of it

#### Scenario: Merging a range across two blocks
- **GIVEN** two paragraphs "Hello world" and "Foo bar" and an index from offset 5 of the first to offset 3 of the second
- **WHEN** `merge({ index })` is called
- **THEN** the document holds one paragraph "Hello bar" with the start block's id, and the result points at offset 5 of it

#### Scenario: Merging a range across several blocks
- **GIVEN** an index starting in block 0 and ending in block 3, where block 2 has no text inputs
- **WHEN** `merge({ index })` is called
- **THEN** blocks 1 and 2 are removed, block 3's remaining content is merged into block 0, and block 3 itself is removed — no other block is

#### Scenario: Merge events are dispatched before it returns
- **GIVEN** a listener on model events, and no model event being dispatched
- **WHEN** `merge()` is called
- **THEN** every event the merge causes has been received when `merge()` returns

#### Scenario: Range starting at the beginning of the start block
- **GIVEN** a paragraph "Hello" followed by a header "World" and an index from offset 0 of the paragraph to offset 2 of the header
- **WHEN** `merge({ index })` is called
- **THEN** the paragraph keeps its id and tool with text "rld", the header is removed, and the result points at offset 0 of the paragraph

#### Scenario: Range covering all the text of both blocks
- **GIVEN** a paragraph "Hello" followed by a header "World" and an index covering both texts completely
- **WHEN** `merge({ index })` is called
- **THEN** an empty paragraph with the start block's id is left, and the result points at its offset 0

#### Scenario: Range starting in an empty block
- **GIVEN** an empty paragraph followed by a header "World" and an index from the paragraph to offset 2 of the header
- **WHEN** `merge({ index })` is called
- **THEN** the paragraph is removed, the header keeps its id and tool with text "rld", and the result points at offset 0 of the header

#### Scenario: Plugin data of the merged blocks
- **GIVEN** two non-empty paragraphs, each with its own plugin data
- **WHEN** the second paragraph is merged into the first
- **THEN** the remaining block has the start block's plugin data, unchanged, and nothing from the end block's

#### Scenario: Invalid merge arguments
- **GIVEN** `{ block }` resolves to no block or to the first block, or `{ index }` is not a text index or starts and ends in the same block
- **WHEN** `merge()` is called
- **THEN** it throws an error describing the problem and the document is unchanged

#### Scenario: Invalid segment in a range
- **GIVEN** an index across three blocks whose first segment names a data key that is not a text input, or an offset past the end of its input
- **WHEN** `merge({ index })` is called
- **THEN** it throws, and no block or text has been removed, in any of the three blocks

#### Scenario: Merging keeps a caret in an untouched block
- **GIVEN** real DOM adapters and the user's caret in a block after the two blocks being merged
- **WHEN** `merge()` is called for that user
- **THEN** the caret stays at the same block id, key and offset, although the merge's `TextAddedEvent` reached the adapter of the merged input

#### Scenario: Caret inside the merged blocks
- **GIVEN** the user's caret is in the end block of the merge
- **WHEN** `merge()` is called for that user
- **THEN** the caret is placed at the returned junction

#### Scenario: Caret in an empty start block that gives way
- **GIVEN** an empty paragraph followed by a paragraph "Second", and the user's caret at offset 0 of the empty paragraph
- **WHEN** `merge({ block: <"Second" id> })` is called for that user
- **THEN** the empty paragraph is removed and the caret is placed at the returned junction `{ block: <"Second" id>, key: 'text', offset: 0 }`, not at the removed block's id

#### Scenario: Listing a block's text inputs
- **GIVEN** a paragraph and a block without text inputs
- **WHEN** `getTextKeys()` is called for each
- **THEN** it returns `['text']` for the paragraph and `[]` for the other block, whether or not the block has finished rendering

#### Scenario: Merging next to a block without text inputs
- **GIVEN** a block without text inputs (e.g. an image) followed by a paragraph
- **WHEN** `merge({ block: <paragraph id> })` is called
- **THEN** it throws an error stating the previous block cannot be merged, and both blocks are unchanged

#### Scenario: Export key path that does not resolve
- **GIVEN** the end block's `conversionConfig.export` is a key path that matches none of its text inputs
- **WHEN** the block is merged
- **THEN** nothing is appended to the start block and the end block is removed

Implemented in `src/components/BlockMerger.ts`, `src/components/BlockManager.ts`, `src/api/BlocksAPI.ts`, validated by co-located `.spec.ts`/`.integration.spec.ts` files.

### Requirement: Range removal
The system SHALL provide `BlocksAPI.removeRange({ index, userId? })`, backed by the core `BlockMerger` component, accepting a text `Index` within one block or across several. It SHALL remove the text inside the range and every block strictly between the edge blocks, blocks without text inputs included, and SHALL return nothing. It SHALL NOT join or remove the edge blocks, whether they were empty before or end up empty. `merge({ index })` SHALL remove the content of its range in the same way before joining the edge blocks.

`removeRange()` SHALL throw, leaving the document unchanged, when `index` is not a text index, has segments not ordered by block, or has a segment naming a block that does not exist, a data key that is not a text input of its block, an input already named by another segment, or a text range outside the input's length. It SHALL NOT require the tools of the edge blocks to be registered. These checks SHALL be made before the first mutation, later mutations SHALL address blocks by id, and only synchronous model operations SHALL be used, as for `merge()`.

The caret of `userId` SHALL stay with the text around it: at the same block id, key and offset, or moved back by the length removed before it in its input. When any part of it was in removed text or in a removed block, it SHALL be placed at the range start.

#### Scenario: Removing a range across blocks
- **GIVEN** a paragraph "Hello", a block without text inputs, and a header "World"
- **WHEN** `removeRange` is called with the range from offset 2 of the paragraph to offset 2 of the header
- **THEN** the document holds the paragraph "He" and the header "rld", each with its id and tool, and the block between is removed

#### Scenario: Edge blocks that end up empty
- **GIVEN** two paragraphs "Hello" and "World"
- **WHEN** `removeRange` is called with a range covering all the text of both
- **THEN** both paragraphs stay, with empty text

#### Scenario: Removing a range within one block
- **GIVEN** a block with the text inputs "Title" and "Body"
- **WHEN** `removeRange` is called with the range from offset 2 of the first to offset 1 of the second
- **THEN** the block stays with "Ti" and "ody"

#### Scenario: Invalid range
- **GIVEN** an index across three blocks whose last segment names a data key that is not a text input, or an offset past the end of its input
- **WHEN** `removeRange` is called
- **THEN** it throws, and no block or text has been removed

#### Scenario: Caret after the removed text
- **GIVEN** the user's caret at offset 4 of the end block's input, and a range ending at offset 2 of that input
- **WHEN** `removeRange` is called for that user
- **THEN** the caret is at offset 2 of the same input of the same block

#### Scenario: Caret in the removed text
- **GIVEN** the user's selection is the range being removed
- **WHEN** `removeRange` is called for that user
- **THEN** the caret is collapsed at the range start

Implemented in `src/components/BlockMerger.ts`, `src/api/BlocksAPI.ts`, validated by co-located `.spec.ts`/`.integration.spec.ts` files.
