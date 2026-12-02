# Model

## Purpose

`@editorjs/model` is the in-memory document model engine: a tree of blocks containing text/value data nodes and inline-formatting fragments, plus multi-user caret tracking. It centralizes CRUD on document structure, text content, and inline formatting, emitting typed events (from `@editorjs/model-types`) for every mutation so collaboration and rendering layers can react. It is an internal engine consumed by `core` and `ot-server`; tools and plugins should depend on `@editorjs/sdk` instead.
## Requirements
### Requirement: EditorJSModel public facade
The system SHALL expose `EditorJSModel` as the single entry point wrapping `EditorDocument` and `CaretManager`, providing block/data/text/caret CRUD, tagging mutations with the acting `_userId`, and re-dispatching document events as `ModelEvents`.

#### Scenario: Local caret follows own edits
- **GIVEN** a user's caret is positioned within a text range
- **WHEN** that same user inserts or removes text before the caret
- **THEN** the caret's position updates to remain consistent with the new text length

#### Scenario: Remote text edits shift local caret
- **GIVEN** a remote user's `TextAddedEvent` or `TextRemovedEvent` affects a block/data key at or before the local caret's `textRange`
- **WHEN** the event is applied to the model
- **THEN** the local caret's `textRange` shifts by the inserted/removed length; if the change occurs after the caret's position, the caret is left unchanged

#### Scenario: Remote block structure changes shift local caret
- **GIVEN** a remote `BlockAddedEvent` or `BlockRemovedEvent` occurs at a block index less than or equal to the local caret's `blockIndex`
- **WHEN** the event is applied to the model
- **THEN** the local caret's `blockIndex` shifts by +1 or -1 accordingly; otherwise it is left unchanged

Implemented in `src/EditorJSModel.ts`, validated by `src/EditorJSModel.spec.ts` and `src/EditorJSModel.integration.spec.ts`.

### Requirement: EditorDocument block container
The system SHALL provide `EditorDocument` as the root container of `BlockNode`s, supporting add/remove/get by index or id (with an O(1) id lookup map), document-level properties, and generic index-based `insertData`/`removeData`/`modifyData` dispatch, bubbling child events with the block index injected.

#### Scenario: Adding a block at an out-of-bounds index
- **GIVEN** a document with N blocks
- **WHEN** `addBlock` is called with an index less than 0 or greater than N
- **THEN** it throws an "Index out of bounds" error

#### Scenario: Adding a block with a duplicate id
- **GIVEN** a block id that already exists in the document
- **WHEN** `addBlock` is called reusing that id
- **THEN** it throws `BlockAlreadyExistsError`

#### Scenario: Appending a block with no index
- **GIVEN** an existing document
- **WHEN** `addBlock` is called without an index
- **THEN** the block is appended at the end and a `BlockAddedEvent` fires carrying the serialized block data and its index

#### Scenario: Modifying text with a formatting value
- **GIVEN** a `TextIndex` and a modified value `{ tool, data }`
- **WHEN** `modifyData` is called
- **THEN** the range is formatted with that `tool` and its `data`, so re-applying a data-carrying tool (e.g. redo or a remote op) keeps the fragment's data

### Requirement: BlockNode data tree
The system SHALL provide `BlockNode` representing a single block's data tree (nested value/text nodes, arrays, and objects) plus its per-plugin `PluginDataNode`s, supporting creation/removal/lookup of data nodes, text insert/remove/format/unformat, plugin-data/value updates, and text content extraction. Updating plugin data for a plugin name the block has no entry for SHALL create that entry rather than throw.

#### Scenario: Creating a data node at an existing key
- **GIVEN** a block already has a data node at a given key
- **WHEN** `createDataNode` is called for that same key
- **THEN** it throws `AlreadyExistingKeyError`

#### Scenario: Creating a data node within an array path
- **GIVEN** a block has an array of data nodes at a path
- **WHEN** `createDataNode` targets an index within that array
- **THEN** existing entries at or after that index are shifted rather than the operation erroring

#### Scenario: Updating plugin data for a new plugin name
- **GIVEN** a block with no plugin data entry named `anchors`
- **WHEN** `updatePluginData('anchors', { id: 'intro' })` is called
- **THEN** a `PluginDataNode` named `anchors` is created, its event listener is attached before any value is set, and a `PluginDataModifiedEvent` bubbles from the block with `previous` `undefined`

#### Scenario: Plugin data events carry the acting user
- **GIVEN** a plugin data change made in a user context
- **WHEN** the event bubbles from the `PluginDataNode` through the `BlockNode`
- **THEN** its `userId` is taken from the active context, like value-node events, rather than a placeholder

Implemented in `src/entities/BlockNode/index.ts`, validated by its co-located `.spec.ts`.

### Requirement: Caret management
The system SHALL provide `CaretManager` as a per-user-id registry of `Caret`s (create/get/update/remove, dispatching Added/Updated/Removed events) and `Caret` as a holder of a nullable `Index` whose `update()` dispatches a `CaretUpdatedEvent` and which serializes via `toJSON()`.

#### Scenario: Registering a new user's caret
- **GIVEN** a user with no existing caret in the document
- **WHEN** `CaretManager` creates a caret for that user id
- **THEN** a `CaretManagerCaretAddedEvent` is dispatched carrying the serialized caret

Implemented in `src/CaretManagement/CaretManager.ts`, `src/CaretManagement/Caret/Caret.ts`, validated by their co-located `.spec.ts` files.

### Requirement: Tool registry and IoC container
The system SHALL provide an internal `ToolsRegistry` and IoC container for tool/service lookup used by the model engine.

#### Scenario: Resolving a registered tool
- **GIVEN** a tool has been registered with the model's IoC container
- **WHEN** internal model code resolves that tool by its token
- **THEN** the registered instance is returned

Implemented in `src/tools/ToolsRegistry.ts`, `src/IoC/`.

### Requirement: Value nodes and plugin data
The system SHALL provide `ValueNode` for leaf non-text data storage and `PluginDataNode` for per-block data owned by a plugin, both participating in the block's event-emitting data tree. A `PluginDataNode` SHALL hold a flat key/value record, SHALL emit one `PluginDataModifiedEvent` per changed key, and SHALL delete a key when it is set to `undefined`.

#### Scenario: Modifying a value node
- **GIVEN** a `ValueNode` holding a leaf value within a block
- **WHEN** its value is updated
- **THEN** a `ValueModifiedEvent` is emitted carrying the previous and new value

#### Scenario: Removing a plugin data key
- **GIVEN** a `PluginDataNode` holding `{ id: 'intro' }`
- **WHEN** `id` is updated to `undefined`
- **THEN** a `PluginDataModifiedEvent` is emitted with `previous` `'intro'` and `value` `undefined`, and the node's serialized form no longer contains `id`

Implemented in `src/entities/ValueNode`, `src/entities/PluginDataNode`.

### Requirement: Generic modification of plugin data
`EditorDocument.modifyData` SHALL apply a `Modified` change addressed by a `PluginDataIndex` by setting that plugin's key on the indexed block to the change's `value`, so undo/redo and remote operations can replay plugin data changes through the generic index-based entry point.

#### Scenario: Replaying a plugin data change by index
- **GIVEN** a block at index 1 whose `anchors` plugin data has `visible: true`
- **WHEN** `modifyData(Index.pluginData(1, 'anchors', 'visible'), { value: false, previous: true })` is called
- **THEN** the block's `anchors.visible` becomes `false` and a `PluginDataModifiedEvent` is emitted with that index

### Requirement: Inline formatted text
The system SHALL provide `TextNode` as the container of a text data node's value and inline formatting. It SHALL support inserting and removing text, reading text, applying (`format`) and removing (`unformat`) an inline tool over a character range, and listing inline fragments. Indices and ranges SHALL be validated against the current text length, and a range's end SHALL NOT be lower than its start. `insertText`, `removeText`, `format` and `unformat` SHALL dispatch `TextAddedEvent`, `TextRemovedEvent`, `TextFormattedEvent` and `TextUnformattedEvent` respectively, with the affected text range and the current context user. `serialized` SHALL return the text value and the fragments as returned by `getFragments()`. `TextNode` SHALL keep its own copy of the data passed to `format` and SHALL return copies of it in fragments and in the dispatched `TextFormattedEvent`, so changes to those objects don't change its state or the events (and the collaboration operations and undo history built from them).

Implemented in `src/entities/inline-text/TextNode/index.ts`, `src/entities/inline-text/FormattedText/index.ts`, `src/entities/inline-text/InlineFormat/index.ts` and `src/entities/inline-text/TextSpan/index.ts`, validated by `src/entities/inline-text/TextNode/*.spec.ts`, `src/entities/inline-text/FormattedText/*.spec.ts`, `src/entities/inline-text/InlineFormat/InlineFormat.spec.ts` and `src/entities/inline-text/specs/InlineFormatting.integration.spec.ts`.

#### Scenario: Inserting text into an empty text node
- **GIVEN** a `TextNode` with no text
- **WHEN** `insertText('abc')` is called
- **THEN** `getText()` returns `abc`, `getFragments()` returns no fragments and a `TextAddedEvent` with text range `[0, 0]` is dispatched

#### Scenario: Removing text with an out-of-range index
- **GIVEN** a `TextNode` with text `abc`
- **WHEN** `removeText(0, 5)` is called
- **THEN** it throws a range validation error and the text is unchanged

#### Scenario: Formatting with an inverted range
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** `format('bold', 3, 1)` is called
- **THEN** it throws a range validation error

#### Scenario: Removing text inside formatting
- **GIVEN** a `TextNode` with text `abcdef` formatted with bold over `[1, 5]`
- **WHEN** `removeText(2, 4)` is called
- **THEN** `removeText` returns `cd`, `getText()` returns `abef` and `getFragments()` returns bold over `[1, 3]`

#### Scenario: Mutating data after formatting
- **GIVEN** a `TextNode` with text `abcd` formatted with link over `[0, 4]` using a data object `{ href: 'a' }`
- **WHEN** that object's `href` is changed to `b`, or the `data` of a fragment returned by `getFragments()` is changed
- **THEN** `getFragments()` still returns link `[0, 4]` with `{ href: 'a' }`, and the dispatched `TextFormattedEvent` still carries `{ href: 'a' }`

#### Scenario: Removing all formatted text drops the fragment
- **GIVEN** a `TextNode` with text `abcd` formatted with bold over `[1, 3]`
- **WHEN** `removeText(1, 3)` is called
- **THEN** `getFragments()` returns no fragments

### Requirement: Canonical inline formatting state
The formatting state of a `TextNode`, and so its fragments, SHALL depend only on which inline tool (with which data) applies to each character, never on the order or the way `format`, `unformat` and text operations were performed, nor on the order of fragments passed to the constructor. Each character SHALL carry at most one format per inline tool. Empty data (`{}`) SHALL be treated as no data and returned without a `data` key, so equal data can't produce different output. Fragments passed to the constructor SHALL be applied sorted by range start ascending, range end descending, tool name, then data, so where fragments of the same tool overlap with different data, the one that sorts later wins whatever order they were passed in.

#### Scenario: Same formatting applied in a different order
- **GIVEN** two `TextNode`s with text `abcd`
- **WHEN** the first gets bold `[0, 2]`, italic `[0, 4]`, bold `[2, 4]` and the second gets bold `[0, 4]`, italic `[0, 4]`
- **THEN** both return the same fragments: bold `[0, 4]`, italic `[0, 4]`

#### Scenario: Loading the same fragments in a different order
- **GIVEN** fragments bold `[0, 3]` and italic `[1, 5]` for text `abcdef`
- **WHEN** one `TextNode` is constructed with them in that order and another with them reversed
- **THEN** both return the same fragments in the same order

#### Scenario: Empty data is the same as no data
- **GIVEN** two `TextNode`s with text `abcd`
- **WHEN** the first gets bold `[0, 2]` with data `{}` and bold `[2, 4]` without data, and the second gets the same with the data swapped
- **THEN** both return a single bold fragment over `[0, 4]` without a `data` key

#### Scenario: Loading conflicting fragments in a different order
- **GIVEN** fragments link `[0, 4]` with `{ href: 'a' }` and link `[2, 6]` with `{ href: 'b' }` for text `abcdef`
- **WHEN** one `TextNode` is constructed with them in that order and another with them reversed
- **THEN** both return link `[0, 2]` with `{ href: 'a' }` and link `[2, 6]` with `{ href: 'b' }`

#### Scenario: Loading conflicting fragments with equal ranges in a different order
- **GIVEN** fragments link `[0, 4]` with `{ href: 'b' }` and link `[0, 4]` with `{ href: 'a' }` for text `abcd`
- **WHEN** one `TextNode` is constructed with them in that order and another with them reversed
- **THEN** both return a single link `[0, 4]` with `{ href: 'b' }`

#### Scenario: Data that differs only by undefined keys
- **GIVEN** fragments link `[0, 4]` with `{ href: 'a' }` and link `[0, 4]` with `{ href: 'a', title: undefined }` for text `abcd`
- **WHEN** one `TextNode` is constructed with them in that order and another with them reversed
- **THEN** both return a single link `[0, 4]` with `{ href: 'a' }` and no `title` key

#### Scenario: Unformatting restores the previous state
- **GIVEN** a `TextNode` with text `abcd` formatted with bold `[0, 4]`
- **WHEN** italic is applied over `[1, 3]` and then removed over `[1, 3]`
- **THEN** `getFragments()` returns only bold `[0, 4]`

### Requirement: Maximal inline fragments
`getFragments()` SHALL return one fragment per maximal stretch of characters formatted with the same tool and equal data. Adjacent or overlapping stretches of the same tool with equal data SHALL be returned as a single fragment; stretches of the same tool whose data differs SHALL be returned as separate fragments. Data equality SHALL default to a deep structural comparison, which an inline tool MAY override with its own comparator. Stored data SHALL follow JSON serialization: keys whose value is `undefined` are dropped and `undefined` array items become `null`. Canonical state holds up to data equality as the effective comparator decides it: where data is equal but not identical, each character SHALL keep the most recently applied data, and a fragment SHALL carry the data of its first character.

#### Scenario: Fragments split by other formatting are merged
- **GIVEN** a `TextNode` with text `abcdef`
- **WHEN** bold `[0, 3]`, italic `[1, 3]`, italic `[3, 6]` and bold `[3, 5]` are applied in that order
- **THEN** `getFragments()` returns bold `[0, 5]` and italic `[1, 6]`

#### Scenario: Adjacent formatting with equal data is merged
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** link `{ href: 'a' }` is applied over `[0, 2]` and then over `[2, 4]`
- **THEN** `getFragments()` returns a single link fragment over `[0, 4]` with data `{ href: 'a' }`

#### Scenario: Equal data written differently
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** link `{ href: 'a', title: 't' }` is applied over `[0, 2]` and link `{ title: 't', href: 'a' }` over `[2, 4]`
- **THEN** `getFragments()` returns a single link fragment over `[0, 4]` carrying the data of its first character, `{ href: 'a', title: 't' }` in that key order

#### Scenario: Adjacent formatting with different data is kept separate
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** link `{ href: 'a' }` is applied over `[0, 2]` and link `{ href: 'b' }` over `[2, 4]`
- **THEN** `getFragments()` returns link `[0, 2]` with `{ href: 'a' }` and link `[2, 4]` with `{ href: 'b' }`

#### Scenario: Removing text joins equal fragments
- **GIVEN** a `TextNode` with text `abcdef`, bold `[0, 2]`, italic `[2, 4]` and bold `[4, 6]`
- **WHEN** `removeText(2, 4)` is called
- **THEN** `getFragments()` returns a single bold fragment over `[0, 4]`

### Requirement: Re-applying an inline tool
When an inline tool is applied over a range where some characters already carry that tool, the system SHALL replace the existing data with the newly supplied data on the affected characters only. When the supplied data is equal to the existing data (under the effective comparator), the formatting state SHALL be left unchanged.

#### Scenario: Re-applying the same tool with different data
- **GIVEN** a `TextNode` with text `abcd` formatted with link `{ href: 'a' }` over `[0, 4]`
- **WHEN** link `{ href: 'b' }` is applied over `[1, 3]`
- **THEN** `getFragments()` returns link `[0, 1]` with `{ href: 'a' }`, link `[1, 3]` with `{ href: 'b' }` and link `[3, 4]` with `{ href: 'a' }`

#### Scenario: Re-applying the same tool with identical data
- **GIVEN** a `TextNode` with text `abcd` formatted with link `{ href: 'a' }` over `[0, 4]`
- **WHEN** link `{ href: 'a' }` is applied over `[1, 3]`
- **THEN** `getFragments()` still returns a single link fragment over `[0, 4]`

### Requirement: Deterministic inline fragment order
`getFragments()` SHALL return fragments sorted by range start ascending, then range end descending, then tool name ascending, so that fragments which contain others come first.

#### Scenario: Containing fragment comes first
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** italic `[1, 3]` is applied and then bold `[0, 4]`
- **THEN** `getFragments()` returns bold `[0, 4]` before italic `[1, 3]`

#### Scenario: Equal ranges are ordered by tool name
- **GIVEN** a `TextNode` with text `abcd`
- **WHEN** italic `[0, 4]` is applied and then bold `[0, 4]`
- **THEN** `getFragments()` returns bold `[0, 4]` before italic `[0, 4]`

### Requirement: Inline fragments in a range
`getFragments(start, end, tool?)` SHALL return the whole fragments (with their full ranges) that share at least one character with `[start, end)`, in the same order as `getFragments()`. Fragments that only touch the range boundary SHALL NOT be returned, and an empty range SHALL return no fragments. When `tool` is passed, only fragments of that tool SHALL be returned.

#### Scenario: Partially covered fragment is returned whole
- **GIVEN** a `TextNode` with text `abcdef` formatted with bold `[1, 5]`
- **WHEN** `getFragments(0, 2)` is called
- **THEN** it returns bold `[1, 5]`

#### Scenario: Touching fragment is not returned
- **GIVEN** a `TextNode` with text `abcdef` formatted with bold `[0, 2]` and italic `[4, 6]`
- **WHEN** `getFragments(2, 4)` is called
- **THEN** it returns no fragments

#### Scenario: Filtering by tool
- **GIVEN** a `TextNode` with text `abcd` formatted with bold `[0, 4]` and italic `[1, 3]`
- **WHEN** `getFragments(0, 4, 'italic')` is called
- **THEN** it returns only italic `[1, 3]`

### Requirement: Inserted text inherits formatting
Text inserted at index `i > 0` SHALL get the formatting of the character at `i - 1`. Text inserted at index `0` of a non-empty text SHALL get the formatting of the first character. Text inserted into an empty text SHALL have no formatting.

#### Scenario: Inserting at the end of a formatted stretch
- **GIVEN** a `TextNode` with text `abcd` formatted with bold `[0, 2]`
- **WHEN** `insertText('X', 2)` is called
- **THEN** `getFragments()` returns bold `[0, 3]`

#### Scenario: Inserting at the start of formatted text
- **GIVEN** a `TextNode` with text `abcd` formatted with bold `[0, 2]`
- **WHEN** `insertText('X', 0)` is called
- **THEN** `getFragments()` returns bold `[0, 3]`

#### Scenario: Inserting after unformatted text
- **GIVEN** a `TextNode` with text `abcd` formatted with bold `[2, 4]`
- **WHEN** `insertText('X', 2)` is called
- **THEN** `getFragments()` returns bold `[3, 5]`

