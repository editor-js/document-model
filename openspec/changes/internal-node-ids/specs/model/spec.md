## ADDED Requirements

### Requirement: Internal identity of block data nodes
The system SHALL assign every `TextNode` and `ValueNode` of a block an opaque `NodeId` string when the node is created, unique within the model instance, and SHALL never put it into serialized block data, model events, collaboration operations or `EditorAPI` results. The model SHALL compute a node's current key from the node's position in the data tree whenever the key is needed, instead of storing it, and SHALL translate a key to a node id and a node id to a key, caching both translations per block and clearing the block's cache, before the change's event is dispatched, on every data node insert or remove, including nodes created by `insertText` or `updateValue` on a missing key. Both translations SHALL return no result, and SHALL NOT throw, for a block that doesn't exist.

#### Scenario: Events of a node after an array insert before it
- **GIVEN** a block with items `A`, `B`, `C` at `items.0`, `items.1`, `items.2`
- **WHEN** an item is inserted at `items.1` and text is then inserted into `B`
- **THEN** the text event carries the key `items.2.content`, and resolving that key gives the id `B` had before the insert

#### Scenario: Events of a node after an array removal before it
- **GIVEN** a block with items `A`, `B`, `C`
- **WHEN** `items.0` is removed and the value of a node in `C` is then modified
- **THEN** the value event carries a key under `items.1`

#### Scenario: Translating keys and ids
- **GIVEN** a block with a text node at `items.1.content`
- **WHEN** the key is translated to an id, an item is inserted at `items.0`, and the id is translated back
- **THEN** the id is unchanged and the key is `items.2.content`

#### Scenario: Removed nodes have no key
- **GIVEN** a node's id
- **WHEN** the node is removed from the block and its id is translated to a key
- **THEN** no key is returned and the removed node dispatches no further events

#### Scenario: Looking up ids in a removed block
- **GIVEN** the id of a node
- **WHEN** its block is removed and the id is translated to a key
- **THEN** no key is returned and nothing is thrown

#### Scenario: A node created together with its parents
- **GIVEN** a block without `items`
- **WHEN** a node is created at `items.0.content` and text is inserted into it
- **THEN** the text event carries the key `items.0.content`

#### Scenario: A node created by inserting text is found
- **GIVEN** a key with no node, already looked up and resolved to no id
- **WHEN** text is inserted at that key, creating the node
- **THEN** resolving the key returns the new node's id

#### Scenario: Ids are not serialized
- **WHEN** a block with text and value nodes is serialized
- **THEN** the serialized data contains no node ids

### Requirement: Initialization events reflect the current data
A `DataNodeAddedEvent` queued while a block is being built SHALL carry the node's key and data as they are when the event is dispatched, and SHALL NOT be dispatched when the node has been removed or replaced by then.

#### Scenario: Node removed before its event
- **GIVEN** a block built with `items`
- **WHEN** a `BlockAddedEvent` listener removes `items`
- **THEN** no `DataNodeAddedEvent` is dispatched for `items`

#### Scenario: Node replaced before its event
- **GIVEN** a block built with `items`
- **WHEN** a `BlockAddedEvent` listener removes `items` and creates it again
- **THEN** one `DataNodeAddedEvent` is dispatched for `items`, carrying the new data

#### Scenario: Data changed before its event
- **GIVEN** a block built with one element in `items`
- **WHEN** a `BlockAddedEvent` listener inserts another element into `items`
- **THEN** the `DataNodeAddedEvent` for `items` carries both elements

## MODIFIED Requirements

### Requirement: EditorJSModel public facade
The system SHALL expose `EditorJSModel` as the single entry point wrapping `EditorDocument` and `CaretManager`, providing block/data/text/caret CRUD, tagging mutations with the acting `_userId`, and re-dispatching document events as `ModelEvents`.

#### Scenario: Local caret follows own edits
- **GIVEN** the current user's caret is positioned within a text range
- **WHEN** that same user inserts or removes text
- **THEN** the model leaves the caret's range as it is, and the adapter or the caller that made the edit sets the caret to its new position

#### Scenario: Remote text edits shift local caret
- **GIVEN** the local caret has a `textRange` in a text node
- **WHEN** a remote user's `TextAddedEvent` or `TextRemovedEvent` for that node is applied to the model
- **THEN** the parts of the `textRange` after the edit shift by the inserted or removed length, and parts inside a removed range move to its start; if the change occurs after the caret's position, the caret is left unchanged

#### Scenario: Remote block structure changes shift local caret
- **GIVEN** the local caret is in a block
- **WHEN** a remote `BlockAddedEvent` or `BlockRemovedEvent` changes that block's index
- **THEN** the local caret's `blockIndex` is the block's new index; if the caret's own block is removed, the caret moves to the block before it, or to no index when there is none; otherwise it is left unchanged

Implemented in `src/EditorJSModel.ts`, validated by `src/EditorJSModel.spec.ts` and `src/EditorJSModel.integration.spec.ts`.

### Requirement: Caret management
The system SHALL provide `CaretManager` as a per-user-id registry of `Caret`s (create/get/update/remove, dispatching Added/Updated/Removed events) and `Caret` as a holder of the user's position, set and read as a nullable `Index`, whose `update()` dispatches a `CaretUpdatedEvent` and which serializes via `toJSON()`.

The system SHALL anchor a caret whose index has a block internally as a list of segments, one per input the selection covers, each holding the block's id and, for a text node, the node's id and the text range, and SHALL compute the caret's key-based `Index` from that anchor whenever it is read or serialized. After a data node or block insert or remove, the system SHALL dispatch a caret update event for every caret whose computed index changed. When text in a caret's node changes, the system SHALL adjust the caret's text range and dispatch a caret update event if it changed, for every caret except the current user's on their own edits. Each end of the range SHALL move independently: an insert SHALL move an end after it, and a collapsed caret or a range start at its position, by the inserted length; a removal SHALL move an end after the removed range back by the removed length, and an end inside it to its start. Carets SHALL be updated before the event of the change is dispatched, and caret update events SHALL be dispatched after it. `update()` SHALL drop segments whose block or node doesn't exist, and SHALL fall back as for a removed node when none is left. When an anchored node or block is removed, its segments SHALL drop out of the anchor. When no segment is left, the caret SHALL fall back to the last segment's block without a data key, or, if that block was removed, to the block before it, or to no index when there is none.

#### Scenario: Registering a new user's caret
- **GIVEN** a user with no existing caret in the document
- **WHEN** `CaretManager` creates a caret for that user id
- **THEN** a `CaretManagerCaretAddedEvent` is dispatched carrying the serialized caret

#### Scenario: The caret stays in its item after an insert above it
- **GIVEN** a caret at offset 2 of `items.1.content`
- **WHEN** an item is inserted at `items.0`
- **THEN** the caret's index is offset 2 of `items.2.content`, and a caret update event carrying that index is dispatched

#### Scenario: A remote caret follows a local removal
- **GIVEN** another user's caret in `items.2.content`
- **WHEN** the local user removes `items.0`
- **THEN** that caret's index is in `items.1.content`, and a caret update event for that user is dispatched

#### Scenario: A remote caret follows local text edits
- **GIVEN** another user's caret at offset 5 of a text node
- **WHEN** the local user inserts 3 characters at offset 0 of that node
- **THEN** that caret is at offset 8, and a caret update event for that user is dispatched

#### Scenario: Remote text changes are matched by node, not by key
- **GIVEN** the current user's caret in an item whose key has shifted since the caret was set
- **WHEN** another user inserts text before the caret in that item
- **THEN** the caret's offset moves by the inserted length

#### Scenario: A remote author's caret moves with their own removal
- **GIVEN** another user's caret at offset 8 of a text node
- **WHEN** that user removes the characters from 5 to 8
- **THEN** that caret is at offset 5

#### Scenario: Text is removed across the caret
- **GIVEN** the current user's caret at offset 3
- **WHEN** another user removes the characters from 0 to 5
- **THEN** the caret is at offset 0

#### Scenario: Text is removed inside a selection
- **GIVEN** the current user's selection from 2 to 8
- **WHEN** another user removes the characters from 4 to 6
- **THEN** the selection is from 2 to 6

#### Scenario: The caret event follows the change
- **GIVEN** the current user's caret at offset 2 of a text node
- **WHEN** another user inserts 3 characters at offset 0
- **THEN** listeners receive the `TextAddedEvent` before the caret update event, and the caret is already at offset 5 when they receive the first

#### Scenario: Setting the caret to a missing key
- **WHEN** a caret is updated with an index whose key has no node
- **THEN** nothing is thrown and that segment is not part of the caret's index

#### Scenario: The caret's node is removed
- **GIVEN** a caret in `items.1.content`
- **WHEN** `items.1` is removed
- **THEN** the caret's index points to the block without a data key, and a caret update event is dispatched

#### Scenario: The caret follows its block
- **GIVEN** the current user's caret in the block at index 2
- **WHEN** another user inserts a block at index 0
- **THEN** the caret's index points to the same block at index 3, and a caret update event is dispatched

#### Scenario: A block is inserted directly above the caret's block
- **GIVEN** the current user's caret in the block at index 2
- **WHEN** another user inserts a block at index 2
- **THEN** the caret's index points to the same block, now at index 3

#### Scenario: The caret's block is removed
- **GIVEN** a caret in the block at index 2
- **WHEN** that block is removed
- **THEN** the caret's index points to the block at index 1, and a caret update event is dispatched

#### Scenario: A selection across items follows them
- **GIVEN** a selection from offset 2 of `items.1.content` to offset 3 of `items.2.content`
- **WHEN** an item is inserted at `items.0`
- **THEN** the selection is from offset 2 of `items.2.content` to offset 3 of `items.3.content`

#### Scenario: An item inside a selection is removed
- **GIVEN** a selection across `items.0.content`, `items.1.content` and `items.2.content`
- **WHEN** `items.1` is removed
- **THEN** the selection covers `items.0.content` and `items.1.content`, the remaining items, with their ranges unchanged

Implemented in `src/CaretManagement/CaretManager.ts`, `src/CaretManagement/Caret/Caret.ts`, validated by their co-located `.spec.ts` files.
