## ADDED Requirements

### Requirement: Data node and value operations
The system SHALL convert a `DataNodeAddedEvent` that is not an initialization event into an `Insert` operation, a `DataNodeRemovedEvent` into a `Delete` operation, and a `ValueModifiedEvent` into a `Modify` operation, each addressed by the event's `DataIndex`. Insert and Delete SHALL carry the removed or added subtree as a one-element `payload` array, or an empty array when the node holds `undefined`, so that it survives JSON. Modify SHALL carry the new value as `payload` and the previous value as `prevPayload`, where either may be any JSON value. The system SHALL ignore `DataNodeAddedEvent`s marked as initialization events: it creates no operation, records nothing for undo, and does not transform the undo/redo stacks against them. `applyOperation` and `ot-server` SHALL convert an operation to model data through one shared helper that unwraps the payload of a `DataIndex` Insert/Delete, where an empty array means `undefined`.

#### Scenario: Local value change is sent and recorded
- **GIVEN** the local user calls `updateValue` for key `items.1.checked` on block 0, changing `false` to `true`
- **WHEN** `CollaborationManager` handles the resulting `ValueModifiedEvent`
- **THEN** it sends a `Modify` operation on `DataIndex(0, 'items.1.checked')` with `payload: true` and `prevPayload: false`, and records it as an undo step

#### Scenario: Local array element insert is sent
- **GIVEN** the local user creates a data node at `items.1` of block 0, whose `items` is an array
- **WHEN** `CollaborationManager` handles the resulting `DataNodeAddedEvent`
- **THEN** it sends an `Insert` operation on `DataIndex(0, 'items.1')` whose `payload` is a one-element array holding the serialized element

#### Scenario: A value key created without initial data
- **GIVEN** a tool registers the value key `caption` on an existing block without initial data
- **WHEN** the `Insert` operation is sent and a peer applies it
- **THEN** the key exists on both sides and holds `undefined`, not `null`, and neither serialized block has a `caption` field

#### Scenario: Initialization events produce no operation
- **GIVEN** a block is added, locally or by a remote operation
- **WHEN** the `DataNodeAddedEvent`s dispatched during its construction reach `CollaborationManager`
- **THEN** no operation is sent, nothing is added to the undo stack, and the undo/redo stacks are not transformed

#### Scenario: Inputs a tool creates for a new block produce no operation
- **GIVEN** a block without its `text` key is added, by the local user, by a remote operation or by loading a document
- **WHEN** the block's tool creates `text` in its constructor as the local user
- **THEN** no operation is sent, nothing is added to the undo stack, and the redo stack is kept

#### Scenario: Keys a tool creates in reaction to a remote change produce no operation
- **GIVEN** the List tool of each client registers `items.0.checked` as `false` when `style` becomes `checklist`
- **WHEN** client A sets `style` to `checklist` and then `items.0.checked` to `true`, and client B receives these changes
- **THEN** only A sends operations, B records no undo step and keeps its redo stack, and the server and both clients end with `items.0.checked` equal to `true`

#### Scenario: Keys created in reaction to a remote change after an undone first change
- **GIVEN** `items.0.checked` holds `undefined` on clients A and B, and client C loaded the document afterwards, so it doesn't have the key
- **WHEN** A sets `style` to `checklist`, and the List tool of each client registers `items.0.checked` as `false`
- **THEN** the server and all clients end with `items.0.checked` equal to `false`

#### Scenario: Remote data operations are applied
- **GIVEN** a remote `Insert`, `Delete` or `Modify` operation on a `DataIndex`
- **WHEN** `applyOperation` is called with it
- **THEN** the model contains, or no longer contains, the subtree or value at that key, exactly as on the author's client

### Requirement: Array position transformation
The system SHALL treat a data-key segment that is a non-negative integer as an array position. When an operation is transformed against an Insert or Delete on a `DataIndex` at `P.i` in the same block, the system SHALL rewrite the position segment of any data or text operation whose key is `P.j` or lies under `P.j`:
- an Insert at `P.i` shifts `j ≥ i` to `j+1`;
- a Delete at `P.i` shifts `j > i` to `j−1`, and turns operations at or under `P.i` into `Neutral`, except an Insert at exactly `P.i`, which stays unchanged.

For two Inserts at exactly the same position, the operation being transformed SHALL shift iff the other operation comes earlier in the transform order (`againstIsLater` is false). A Delete of a key whose last segment is not an integer SHALL turn every operation at or under that key into `Neutral`, except an `Insert` or `Modify` on a `DataIndex` at exactly that key. Formatting, a `Modify` on a `TextIndex`, SHALL become `Neutral` too.

#### Scenario: Text edit inside a shifted element
- **GIVEN** a text insert on `TextIndex` with `dataKey: 'items.3.content'` in block 0
- **WHEN** it is transformed against an Insert on `DataIndex(0, 'items.1')`
- **THEN** its `dataKey` becomes `items.4.content`, and its block index, text range and payload are unchanged

#### Scenario: Element of an array of primitives shifted by an insert
- **GIVEN** block 0 has `items: ['a', 'b']` and a `Modify` on `DataIndex(0, 'items.1')`
- **WHEN** it is transformed against an Insert on `DataIndex(0, 'items.1')`
- **THEN** its key becomes `items.2`

#### Scenario: Value change before the deleted element is not affected
- **GIVEN** a `Modify` on `DataIndex(0, 'items.0.depth')`
- **WHEN** it is transformed against a Delete on `DataIndex(0, 'items.2')`
- **THEN** it is returned unchanged

#### Scenario: Value change inside a deleted element
- **GIVEN** a `Modify` on `DataIndex(0, 'items.2.checked')`
- **WHEN** it is transformed against a Delete on `DataIndex(0, 'items.2')`
- **THEN** it becomes `Neutral`

#### Scenario: Edit after a deleted element
- **GIVEN** block 0 holds an array `items` of three elements, client X deletes `items.1` and client Y inserts text into `items.2.content`, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients keep Y's text, which is now in `items.1.content`

#### Scenario: Deleting the same element twice
- **GIVEN** two concurrent Deletes on `DataIndex(0, 'items.2')`
- **WHEN** the second one is transformed against the first
- **THEN** it becomes `Neutral`

#### Scenario: Concurrent inserts at the same position converge
- **GIVEN** clients X and Y both insert an element at `items.1` of block 0 at the same revision, and the server processes Y's operation first
- **WHEN** the server transforms X's operation against Y's, and client X transforms Y's broadcast operation against its pending operation
- **THEN** the server and both clients hold Y's element at `items.1` and X's element at `items.2`

#### Scenario: Operations in another array or block are not shifted
- **GIVEN** an operation on key `rows.3` in block 0, or on `items.3` in block 1
- **WHEN** it is transformed against an Insert on `DataIndex(0, 'items.1')`
- **THEN** it is returned unchanged

### Requirement: Same-key and overlapping data write conflicts
The system SHALL treat a `Modify` operation on a `DataIndex`, and an `Insert` operation on a `DataIndex` whose last segment is not an integer, as a write that replaces whatever is at its key. Any operation on a `TextIndex`, formatting included, SHALL be treated as a text operation, not as a write. Two keys overlap when they are equal or one is a prefix of the other by whole segments.

When the other operation is an `Insert` or a `Delete` at an array position, the array position rules alone SHALL decide the result. The rules of this requirement apply when the other operation is any other data operation, and SHALL compare the keys as they are, without shifting them.

For two writes on the same block and data key, the operation being transformed SHALL become `Neutral` iff the other operation comes later (`againstIsLater` is true). Otherwise it SHALL be returned unchanged, to be applied after the other one.

An operation of any kind under the key of a write in the same block SHALL become `Neutral` when transformed against that write, whatever the order. A write transformed against an operation under its key SHALL be returned unchanged.

When the key's last segment is not an integer, a `Delete` or a text operation at exactly the key of a write in the same block SHALL become `Neutral` when transformed against that write, whatever the order, and the write transformed against it SHALL be returned unchanged.

When the key's last segment is an integer, a text operation at exactly the key of a `Modify` SHALL become `Neutral` when transformed against it, whatever the order, and the `Modify` transformed against it SHALL be returned unchanged. An `Insert` or a `Delete` at exactly that key SHALL be returned unchanged when transformed against the `Modify`, and the `Modify` follows the array position rules.

Any other combination of a data or text operation with a data operation in the same block SHALL be returned unchanged.

#### Scenario: Concurrent value changes converge on the later write
- **GIVEN** clients X and Y both modify `items.0.depth` of block 0 at the same revision, and the server processes Y's operation first
- **WHEN** the server transforms X's operation against Y's, and client X transforms Y's broadcast operation against its pending operation
- **THEN** the server and both clients end with X's value

#### Scenario: Replacing an object wins over a concurrent write inside it
- **GIVEN** client X inserts `meta` as `{ url: 'a' }` and client Y inserts `meta.url` as `'b'` in block 0, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with `meta` equal to `{ url: 'a' }`

#### Scenario: Re-creating a key wins over a concurrent delete of it
- **GIVEN** client X inserts `meta` as `{ url: 'a' }` and client Y deletes `meta` in block 0, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with `meta` equal to `{ url: 'a' }`

#### Scenario: Value change at a deleted key is kept
- **GIVEN** a `Modify` on `DataIndex(0, 'meta')` and a concurrent `Delete` on `DataIndex(0, 'meta')`
- **WHEN** each is transformed against the other
- **THEN** the `Modify` is returned unchanged and the `Delete` becomes `Neutral`

#### Scenario: Text edit at a replaced key
- **GIVEN** a text insert on `TextIndex` with `dataKey: 'caption'` and a concurrent `Insert` on `DataIndex(0, 'caption')` in block 0
- **WHEN** each is transformed against the other, earlier or later
- **THEN** the text insert becomes `Neutral` and the `Insert` is returned unchanged

#### Scenario: Formatting at a replaced key
- **GIVEN** block 0 holds a `Text` at `caption`, client X inserts a new `Text` over `caption` and client Y makes a range of the old one bold, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with X's `caption`, without the bold range

#### Scenario: Formatting at a deleted key
- **GIVEN** block 0 holds a `Text` at `caption`, client X deletes `caption` and client Y makes a range of it bold, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end without `caption`

#### Scenario: Text edit inside a replaced object
- **GIVEN** a text insert on `TextIndex` with `dataKey: 'meta.caption'` in block 0
- **WHEN** it is transformed against an `Insert` on `DataIndex(0, 'meta')`, earlier or later
- **THEN** it becomes `Neutral`

#### Scenario: Two value changes at an array position
- **GIVEN** block 0 holds `prim: ['a', 'b', 'c']`, client X modifies `prim.1` to `'x'` and client Y modifies it to `'y'`, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with the value the server processed last

#### Scenario: Insert and value change at an array position
- **GIVEN** block 0 holds `prim: ['a', 'b', 'c']`, client X inserts `'n'` at `prim.1` and client Y modifies `prim.1` to `'y'`, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with `['a', 'n', 'y', 'c']`

#### Scenario: Delete and value change at an array position
- **GIVEN** block 0 holds `prim: ['a', 'b', 'c']`, client X deletes `prim.1` and client Y modifies `prim.1` to `'y'`, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with `['a', 'c']`

#### Scenario: Text edit and value change at an array position
- **GIVEN** block 0 holds an array `texts` of `Text` nodes, client X inserts text into `texts.1` and client Y modifies `texts.1` to the value `'y'`, at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's broadcast operation against its pending operation
- **THEN** the server and both clients end with the value `'y'` at `texts.1`

#### Scenario: Sibling keys do not overlap
- **GIVEN** a `Modify` on `DataIndex(0, 'metadata')`
- **WHEN** it is transformed against an `Insert` on `DataIndex(0, 'meta')`
- **THEN** it is returned unchanged

### Requirement: Undo and redo of data operations
The system SHALL undo a recorded data-node Insert by deleting that node, a data-node Delete by re-inserting the recorded subtree at its key, and a value Modify by restoring `prevPayload`. Redo SHALL re-apply the original. The undo/redo stacks SHALL be transformed against remote data operations under the same rules as any other remote operation.

#### Scenario: Undoing an item indent
- **GIVEN** the local user changed `items.1.depth` from `0` to `1`
- **WHEN** `undo()` is called
- **THEN** `items.1.depth` is `0` again and the inverse `Modify` is sent to the server, and a following `redo()` sets it back to `1`

#### Scenario: Undoing the first change of an optional value
- **GIVEN** item 1 of block 0 has no `checked` field, and the local user sets `items.1.checked` to `true`, which records a `Modify` with `prevPayload` undefined
- **WHEN** `undo()` is called
- **THEN** `items.1.checked` holds `undefined`, the serialized block has no `checked` field for item 1, and every peer ends up the same

#### Scenario: Undoing an item removal
- **GIVEN** the local user removed the data node at `items.2`
- **WHEN** `undo()` is called
- **THEN** the removed element, including its text content, is inserted back at `items.2` and later elements shift back by one

#### Scenario: Undo stack follows a remote insert
- **GIVEN** the undo stack holds a local `Modify` on `items.2.checked`
- **WHEN** a remote Insert on `items.0` of the same block arrives and `undo()` is called
- **THEN** the undo restores `prevPayload` on `items.3.checked`

#### Scenario: Undoing a delete after a remote re-creation
- **GIVEN** the local user deleted `meta` in block 0, and a remote Insert then re-created `meta`
- **WHEN** `undo()` is called
- **THEN** the entry for the delete is not undone, nothing is sent for it, and `meta` keeps the collaborator's subtree

#### Scenario: Undoing a local replace
- **GIVEN** block 0 holds `meta: { url: 'a' }`, and a plugin calls `document.insertData` with `{ url: 'b' }` on `DataIndex(0, 'meta')`, which is sent and recorded as a `Delete` and an `Insert`
- **WHEN** the local user undoes the whole replace
- **THEN** a `Delete` of `{ url: 'b' }` and then an `Insert` of `{ url: 'a' }` are sent, and every peer ends with `meta` equal to `{ url: 'a' }`

#### Scenario: Remote replace rebases the stacks like a single insert
- **GIVEN** an undo stack with entries at, under and outside `meta` in block 0
- **WHEN** a remote `Insert` that replaces the existing `meta` is applied, dispatching `DataNodeRemoved` and then `DataNodeAdded`
- **THEN** the stacks end up the same as when rebased against that single `Insert`

#### Scenario: Undoing two inserts after a remote insert between them
- **GIVEN** the local user inserted element L1 at `items.0` of block 0, then element L2 at `items.0` as a separate step, giving `[L2, L1]`
- **WHEN** a remote Insert of element R at `items.1` arrives, giving `[L2, R, L1]`, and `undo()` is called twice
- **THEN** the first undo removes L2 and the second removes L1, leaving `[R]`

#### Scenario: Undo after a collaborator overwrote the value
- **GIVEN** the local user changed `items.0.depth` of block 0 from `0` to `1` and then to `2`, as two undo steps, and a collaborator then set it to `5`
- **WHEN** `undo()` is called
- **THEN** both entries have been dropped and `items.0.depth` stays `5`
