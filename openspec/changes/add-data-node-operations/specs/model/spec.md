## ADDED Requirements

### Requirement: Data node event attribution
The system SHALL dispatch the `DataNodeAddedEvent` of a `createDataNode` call on an already constructed `BlockNode` synchronously, so the event carries the `userId` of the `EditorJSModel` call that caused it. Data nodes created while a `BlockNode` is being constructed SHALL still dispatch `DataNodeAddedEvent` after the block's `BlockAddedEvent`, marked as initialization events. A `createDataNode` call on a constructed block SHALL NOT be marked, except as "Inputs created while a block is added are initialization" specifies. `BlockNode`, `EditorDocument` and `EditorJSModel` SHALL re-dispatch every child `BaseDocumentEvent` through `withIndex`, so the marker, and any other detail field an event class carries, is kept at every level.

#### Scenario: Explicit data node creation is attributed
- **GIVEN** a block exists at index 0
- **WHEN** `EditorJSModel.createDataNode('user-1', 0, 'items.1', element)` is called
- **THEN** a `DataNodeAddedEvent` for `items.1` is dispatched before the call returns, with `userId: 'user-1'`, and is not marked as an initialization event

#### Scenario: Construction-time data nodes are marked
- **GIVEN** `addBlock` is called with data containing keys `style` and `items`
- **WHEN** the block's events are dispatched
- **THEN** `BlockAddedEvent` comes first, followed by one `DataNodeAddedEvent` per key, each marked as an initialization event

### Requirement: Inputs created while a block is added are initialization
`EditorJSModel` SHALL mark a `DataNodeAddedEvent` for a block as an initialization event when it is produced while the model dispatches that block's `BlockAddedEvent`, for example when the block's tool creates a missing input in its constructor. The block SHALL be matched by its `BlockNode`, not by the index in the event. The marked event SHALL keep its `userId`. A `DataNodeAddedEvent` produced at any other time SHALL NOT be marked by this rule.

#### Scenario: A tool creates a missing input while its block is added
- **GIVEN** a `Changed` listener creates data node `text` in block *X* with `createDataNode('user-1', …)` when it receives the `BlockAddedEvent` of *X*, which was added with `data: {}`
- **WHEN** the resulting `DataNodeAddedEvent` for `text` is dispatched
- **THEN** it is marked as an initialization event and carries `userId: 'user-1'`

#### Scenario: Creating an input outside a block's addition
- **GIVEN** a constructed block, and no `BlockAddedEvent` for it is being dispatched
- **WHEN** the local user creates a data node in it
- **THEN** the `DataNodeAddedEvent` is not marked as an initialization event

#### Scenario: The block's index shifts during its addition
- **GIVEN** while the `BlockAddedEvent` of block *X* at index 1 is dispatched, one listener inserts a block at index 0, and then the tool of *X* creates its missing `text` input
- **WHEN** the events are dispatched
- **THEN** the `DataNodeAddedEvent` for `text` in *X*, now at index 2, is marked as an initialization event

#### Scenario: Another block's addition doesn't mark the input
- **GIVEN** a listener creates a data node in block *Y* while the `BlockAddedEvent` of block *X* is dispatched
- **WHEN** the event is dispatched
- **THEN** it is not marked as an initialization event

### Requirement: Replaying data changes by index
The system SHALL apply data changes addressed by a `DataIndex` through `EditorDocument.insertData`, `removeData` and `modifyData`:
- `modifyData` SHALL set the value at the key via `updateValue`, or, when the key holds an object, an array or a `Text`, replace that node with a value node, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent`;
- `insertData` SHALL splice the subtree in when the key's parent is an array, create it when the key is absent, and replace the existing node otherwise, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent`;
- `removeData` SHALL remove the node at the key.

The direct `createDataNode` method SHALL keep throwing `AlreadyExistingKeyError` for an existing key, and `updateValue` SHALL keep throwing for a key that doesn't hold a value.

#### Scenario: Modifying a value by index
- **GIVEN** block 0 has value `1` at `items.0.depth`
- **WHEN** `modifyData(DataIndex(0, 'items.0.depth'), { value: 0, previous: 1 })` is called
- **THEN** the value at `items.0.depth` is `0` and a `ValueModifiedEvent` is dispatched

#### Scenario: Modifying a key that holds an object replaces it
- **GIVEN** block 0 holds the object `{ url: 'a' }` at `meta`
- **WHEN** `modifyData(DataIndex(0, 'meta'), { value: 'b', previous: undefined })` is called
- **THEN** `meta` holds the value `'b'`, no error is thrown, and `DataNodeRemovedEvent` then `DataNodeAddedEvent` are dispatched

#### Scenario: Inserting over an existing object key replaces it
- **GIVEN** block 0 has a value node at `meta`
- **WHEN** `insertData(DataIndex(0, 'meta'), newSubtree)` is called
- **THEN** `meta` holds `newSubtree`, no error is thrown, and `DataNodeRemovedEvent` then `DataNodeAddedEvent` are dispatched

### Requirement: Checking whether a data key exists
The system SHALL provide `hasDataNode(blockIndexOrId, dataKey)` on `EditorJSModel` and `EditorDocument`, and `hasDataNode(dataKey)` on `BlockNode`, returning whether the key exists in the block's data, whatever it holds.

#### Scenario: A value node holding undefined exists
- **GIVEN** `items.1.checked` of block 0 was set to `true` and then back to `undefined`
- **WHEN** `hasDataNode(0, 'items.1.checked')` and `getDataNode(0, 'items.1.checked')` are called
- **THEN** the first returns `true` and the second returns `undefined`

#### Scenario: A missing key
- **GIVEN** block 0 has no `items.1.checked`
- **WHEN** `hasDataNode(0, 'items.1.checked')` is called
- **THEN** it returns `false`
