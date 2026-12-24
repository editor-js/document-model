## ADDED Requirements

### Requirement: Data node event attribution
The system SHALL dispatch the `DataNodeAddedEvent` of a `createDataNode` call on an already constructed `BlockNode` synchronously, so the event carries the `userId` of the `EditorJSModel` call that caused it. Data nodes created while a `BlockNode` is being constructed SHALL still dispatch `DataNodeAddedEvent` after the block's `BlockAddedEvent`, marked as initialization events. A `createDataNode` call on a constructed block SHALL NOT be marked, except as "Inputs created while a block is added are initialization" and "Keys created in reaction to a remote change are initialization" specify. `BlockNode`, `EditorDocument` and `EditorJSModel` SHALL re-dispatch every child `BaseDocumentEvent` through `withIndex`, so the marker, and any other detail field an event class carries, is kept at every level.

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

### Requirement: Keys created in reaction to a remote change are initialization
`EditorJSModel` SHALL mark a `DataNodeAddedEvent` for a block as an initialization event when the local user causes it while the model dispatches another user's event for the same block. The block SHALL be matched by its `BlockNode`, and the marked event SHALL keep its `userId`. An element created at an array position SHALL NOT be marked by this rule. A `BlockRemovedEvent` SHALL NOT count as an event for any block here, because its index no longer points to the removed block.

#### Scenario: A tool reacts to a remote change
- **GIVEN** a listener of the local user creates `items.0.checked` in block *X* when `style` of *X* becomes `checklist`
- **WHEN** another user's change sets `style` to `checklist`
- **THEN** the `DataNodeAddedEvent` for `items.0.checked` is marked as an initialization event and carries the local user's `userId`

#### Scenario: A tool reacts to a local change
- **GIVEN** the same listener
- **WHEN** the local user sets `style` to `checklist`
- **THEN** the `DataNodeAddedEvent` for `items.0.checked` is not marked

#### Scenario: A tool adds an array element in reaction to a remote change
- **GIVEN** a listener of the local user creates an element at `items.1` in block *X* when `style` of *X* changes
- **WHEN** another user's change to `style` is dispatched
- **THEN** the `DataNodeAddedEvent` for `items.1` is not marked

#### Scenario: A listener reacts to a remote block removal
- **GIVEN** a listener of the local user creates a data node in block *Y* when the block before it is removed
- **WHEN** another user removes that block, so *Y* takes its index
- **THEN** the `DataNodeAddedEvent` is not marked

### Requirement: Replaying data changes by index
The system SHALL apply data changes addressed by a `DataIndex` through `EditorDocument.insertData`, `removeData` and `modifyData`:
- `modifyData` SHALL set the value at the key via `updateValue`, or, when the key holds an object, an array or a `Text`, replace that node with a single value node, also when the new value is a plain object or an array, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent` with the value node's serialized form;
- `insertData` SHALL splice the subtree in when the key's parent is an array, create it when the key is absent or holds `undefined`, and replace the existing node otherwise, dispatching `DataNodeRemovedEvent` then `DataNodeAddedEvent`;
- `removeData` SHALL remove the node at the key.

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

### Requirement: A key holding undefined counts as missing
`createDataNode` SHALL treat an object key whose value node holds `undefined` as missing: it SHALL create the data at the key and dispatch `DataNodeAddedEvent`, without throwing `AlreadyExistingKeyError`. If the new data is `undefined` as well, it SHALL do nothing.

#### Scenario: Registering a key after undoing its first change
- **GIVEN** the user checked item 0 of a List block for the first time, which created `items.0.checked`, and undid it, so the key holds `undefined`
- **WHEN** the tool calls `registerValueKey('items.0.checked', false)`, for example when switching to the checklist style
- **THEN** nothing is thrown, `items.0.checked` holds `false`, and a `DataNodeAddedEvent` is dispatched

#### Scenario: Registering a value key twice without initial data
- **GIVEN** the tool called `registerValueKey('checked')` without initial data
- **WHEN** it calls `registerValueKey('checked')` again
- **THEN** nothing is thrown and no event is dispatched
