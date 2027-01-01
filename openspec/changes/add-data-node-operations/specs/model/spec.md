## ADDED Requirements

### Requirement: Data node event attribution
The system SHALL dispatch the `DataNodeAddedEvent` of a `createDataNode` call on an already constructed `BlockNode` synchronously, so the event carries the `userId` of the `EditorJSModel` call that caused it. Data nodes created while a `BlockNode` is being constructed SHALL still dispatch `DataNodeAddedEvent` after the block's `BlockAddedEvent`, marked as initialization events, unless the node has been removed or replaced before that. They SHALL carry the data the node holds when the event is dispatched. A `createDataNode` call on a constructed block SHALL NOT be marked, except as "Default keys are initialization" specifies. `BlockNode`, `EditorDocument` and `EditorJSModel` SHALL re-dispatch every child `BaseDocumentEvent` through `withIndex`, so the marker, and any other detail field an event class carries, is kept at every level.

#### Scenario: Explicit data node creation is attributed
- **GIVEN** a block exists at index 0
- **WHEN** `EditorJSModel.createDataNode('user-1', 0, 'items.1', element)` is called
- **THEN** a `DataNodeAddedEvent` for `items.1` is dispatched before the call returns, with `userId: 'user-1'`, and is not marked as an initialization event

#### Scenario: Construction-time data nodes are marked
- **GIVEN** `addBlock` is called with data containing keys `style` and `items`
- **WHEN** the block's events are dispatched
- **THEN** `BlockAddedEvent` comes first, followed by one `DataNodeAddedEvent` per key, each marked as an initialization event

#### Scenario: Initial data is changed before its event
- **GIVEN** a listener sets `style` to `'b'` when it receives the `BlockAddedEvent` of a block added with `style: 'a'`
- **WHEN** the initialization event for `style` is dispatched
- **THEN** it carries `'b'`

### Requirement: Default keys are initialization
`createDataNode` SHALL accept an optional `isInitialization` parameter, `false` by default, which tells that every client creates the node on its own. The `DataNodeAddedEvent` of such a call SHALL be marked as an initialization event and keep its `userId`. The mark SHALL NOT depend on when the node is created: a node created without `isInitialization` SHALL NOT be marked, also while its block is being added.

#### Scenario: A tool registers a missing input of its new block
- **GIVEN** a `Changed` listener creates data node `text` in block *X* with `createDataNode('user-1', …)` and `isInitialization: true` when it receives the `BlockAddedEvent` of *X*, which was added with `data: {}`
- **WHEN** the resulting `DataNodeAddedEvent` for `text` is dispatched
- **THEN** it is marked as an initialization event and carries `userId: 'user-1'`

#### Scenario: A tool registers a key when its block changes
- **GIVEN** a listener of the local user creates `items.0.checked` with `isInitialization: true` when `style` becomes `checklist`
- **WHEN** the local user or another user sets `style` to `checklist` in an existing block
- **THEN** the `DataNodeAddedEvent` for `items.0.checked` is marked as an initialization event and carries the local user's `userId`

#### Scenario: Other data is created while a block is added
- **GIVEN** a listener creates a data node without `isInitialization` when it receives the `BlockAddedEvent` of its block
- **WHEN** the event is dispatched
- **THEN** it is not marked as an initialization event

### Requirement: Defaults can't add array elements or text
`createDataNode` with `isInitialization` SHALL throw if it would add an array element or text: at an array position, by creating a missing element for a key inside of it, or with data that has a non-empty array or a non-empty `Text` in it. The data SHALL NOT change, and no event SHALL be dispatched. An array stored as a single value SHALL be allowed.

#### Scenario: A tool registers the first item
- **GIVEN** a block without `items`
- **WHEN** its tool creates `items.0`, `items.0.content` or `items` with one element with `isInitialization: true`
- **THEN** an error is thrown that tells to put them in the data of the block, or to add them when the user edits it

#### Scenario: A tool registers a text with a default
- **GIVEN** a block without `title`
- **WHEN** its tool registers `title` with the text `Untitled`
- **THEN** an error is thrown, while registering it with an empty text creates it

#### Scenario: A tool registers a key in an existing element
- **GIVEN** a block with one element in `items`
- **WHEN** its tool creates `items.0.checked` with `isInitialization: true`
- **THEN** the key is created, and its event is marked as an initialization event

### Requirement: Loading a document with invalid keys
`initializeDocument` SHALL check every data key of the new document, at any depth, before it clears the current one.

#### Scenario: A key with brackets in a loaded document
- **GIVEN** a document is loaded
- **WHEN** `initializeDocument` is called with a document whose last block has the key `items[0]`
- **THEN** it throws, the current document stays as it was, and no events are dispatched

### Requirement: Replaying data changes by index
The system SHALL apply data changes addressed by a `DataIndex` through `EditorDocument.insertData`, `removeData` and `modifyData`:
- `modifyData` SHALL set the value at the key via `updateValue`, or, when the key holds an object, an array or a `Text`, replace that node with a single value node, also when the new value is a plain object or an array, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent` with the value node's serialized form;
- `insertData` SHALL splice the subtree in when the key's parent is an array, create it when the key is absent or holds `undefined`, do nothing when the key already holds the same data, and replace the existing node otherwise, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent`;
- `removeData` SHALL remove the node at the key.

If a listener changes or moves the new node while `DataNodeRemovedEvent` is dispatched, `DataNodeAddedEvent` SHALL carry the changed data and the current key. If the listener removes or replaces the node, `DataNodeAddedEvent` SHALL NOT be dispatched for it.

The direct `createDataNode` method SHALL keep throwing `AlreadyExistingKeyError` for a key that holds anything but `undefined`, and `updateValue` SHALL keep throwing for a key that doesn't hold a value.

#### Scenario: Modifying a value by index
- **GIVEN** block 0 has value `1` at `items.0.depth`
- **WHEN** `modifyData(DataIndex(0, 'items.0.depth'), { value: 0, previous: 1 })` is called
- **THEN** the value at `items.0.depth` is `0` and a `ValueModifiedEvent` is dispatched

#### Scenario: Modifying a key that holds an object replaces it
- **GIVEN** block 0 holds the object `{ url: 'a' }` at `meta`
- **WHEN** `modifyData(DataIndex(0, 'meta'), { value: 'b', previous: undefined })` is called
- **THEN** `meta` holds the value `'b'`, no error is thrown, and `DataNodeRemovedEvent` then `DataNodeAddedEvent` are dispatched

#### Scenario: Replacing a node with an object value
- **GIVEN** block 0 holds a `Text` at `meta`
- **WHEN** `modifyData(DataIndex(0, 'meta'), { value: { url: 'a' }, previous: undefined })` is called
- **THEN** `meta` is one value node holding `{ url: 'a' }`, there is no data node at `meta.url`, and the `DataNodeAddedEvent` carries the object marked as a value

#### Scenario: Inserting over a key that holds undefined
- **GIVEN** block 0 has a value node holding `undefined` at `meta`
- **WHEN** `insertData(DataIndex(0, 'meta'), newSubtree)` is called
- **THEN** `meta` holds `newSubtree`, and only a `DataNodeAddedEvent` is dispatched

#### Scenario: Inserting over an existing object key replaces it
- **GIVEN** block 0 has a value node holding `'a'` at `meta`
- **WHEN** `insertData(DataIndex(0, 'meta'), newSubtree)` is called
- **THEN** `meta` holds `newSubtree`, no error is thrown, and `DataNodeRemovedEvent` then `DataNodeAddedEvent` are dispatched

#### Scenario: A tool creates its missing keys while a node is replaced
- **GIVEN** a tool that creates `meta` with a default when `meta` is removed and missing
- **WHEN** a remote `insertData` or `modifyData` replaces `meta`
- **THEN** `meta` already holds the new data while `DataNodeRemovedEvent` is dispatched, the tool creates nothing, and the new data is kept

#### Scenario: A listener moves the node which is being inserted
- **GIVEN** a listener adds an element at `items.0` when it receives the `DataNodeRemovedEvent` of a replaced `items.0`
- **WHEN** the replace is done
- **THEN** the `DataNodeAddedEvent` for the new node carries `items.1`

### Requirement: A key holding undefined counts as missing
`createDataNode` SHALL treat an object key whose value node holds `undefined` as missing: it SHALL create the data at the key and dispatch `DataNodeAddedEvent`, without throwing `AlreadyExistingKeyError`. If the new data is `undefined` as well, it SHALL do nothing. When any method creates data inside of such a key, it SHALL create the key as an object, or as an array if the next segment is a position.

#### Scenario: Registering a key after undoing its first change
- **GIVEN** the user checked item 0 of a List block for the first time, which created `items.0.checked`, and undid it, so the key holds `undefined`
- **WHEN** the tool calls `registerValueKey('items.0.checked', false)`, for example when switching to the checklist style
- **THEN** nothing is thrown, `items.0.checked` holds `false`, and a `DataNodeAddedEvent` is dispatched

#### Scenario: Registering a value key twice without initial data
- **GIVEN** the tool called `registerValueKey('checked')` without initial data
- **WHEN** it calls `registerValueKey('checked')` again
- **THEN** nothing is thrown and no event is dispatched

#### Scenario: Creating a member of a key that holds undefined
- **GIVEN** `meta` holds `undefined` on client A, and client B loaded the document afterwards, so it doesn't have `meta`
- **WHEN** B creates `meta.url` and A receives it
- **THEN** both clients end with `meta` equal to `{ url }`

#### Scenario: Inserting the same data again
- **GIVEN** `meta` holds `{ url: 'a' }`
- **WHEN** `insertData(DataIndex(0, 'meta'), { url: 'a' })` is called
- **THEN** nothing changes and no event is dispatched

#### Scenario: A listener removes the node which is being inserted
- **GIVEN** a listener removes `meta` when it receives its `DataNodeRemovedEvent`
- **WHEN** `insertData` replaces `meta`
- **THEN** `meta` is missing, and the last event about it is `DataNodeRemovedEvent`

## MODIFIED Requirements

### Requirement: BlockNode data tree
The system SHALL provide `BlockNode` representing a single block's data tree (nested value/text nodes, arrays, and objects) plus its per-plugin `PluginDataNode`s, supporting creation/removal/lookup of data nodes, text insert/remove/format/unformat, plugin-data/value updates, and text content extraction. Updating plugin data for a plugin name the block has no entry for SHALL create that entry rather than throw. A data node SHALL only be created inside of an object or an array: a key inside of a value or a text, or a key in an array that isn't a position, SHALL be rejected with `InvalidParentError`. Inserting text at a missing key SHALL only be possible at position 0, otherwise the block SHALL NOT change. A position past the end of an array SHALL be replaced with the position after its last element when a node is created.

#### Scenario: Creating a data node at an existing key
- **GIVEN** a block already has a data node at a given key outside of an array, which holds anything but `undefined`
- **WHEN** `createDataNode` is called for that same key
- **THEN** it throws `AlreadyExistingKeyError`

#### Scenario: Creating a data node within an array path
- **GIVEN** a block has an array of data nodes at a path
- **WHEN** `createDataNode` targets an index within that array
- **THEN** existing entries at or after that index are shifted rather than the operation erroring

#### Scenario: Creating a data node past the end of an array
- **GIVEN** `items` holds one element
- **WHEN** `createDataNode` is called for `items.5`
- **THEN** the element is added at `items.1`, and the `DataNodeAddedEvent` carries `items.1`

#### Scenario: Creating a data node inside of a value
- **GIVEN** `meta` holds the value `'a'`
- **WHEN** `createDataNode`, `updateValue` or `insertText` is called for `meta.url`
- **THEN** it throws `InvalidParentError`, and the block doesn't change

#### Scenario: A key in an array that isn't a position
- **GIVEN** `items` is an array
- **WHEN** `createDataNode`, `updateValue` or `insertText` is called for `items.name`
- **THEN** it throws `InvalidParentError`, no event is dispatched, and the block doesn't change

#### Scenario: Inserting text past the start of a missing text
- **GIVEN** a block without `title`
- **WHEN** `insertText` is called for `title` at position 5
- **THEN** it throws, and the block still has no `title`

#### Scenario: Updating plugin data for a new plugin name
- **GIVEN** a block with no plugin data entry named `anchors`
- **WHEN** `updatePluginData('anchors', { id: 'intro' })` is called
- **THEN** a `PluginDataNode` named `anchors` is created, its event listener is attached before any value is set, and a `PluginDataModifiedEvent` bubbles from the block with `previous` `undefined`

#### Scenario: Plugin data events carry the acting user
- **GIVEN** a plugin data change made in a user context
- **WHEN** the event bubbles from the `PluginDataNode` through the `BlockNode`
- **THEN** its `userId` is taken from the active context, like value-node events, rather than a placeholder

Implemented in `src/entities/BlockNode/index.ts`, validated by its co-located `.spec.ts`.
