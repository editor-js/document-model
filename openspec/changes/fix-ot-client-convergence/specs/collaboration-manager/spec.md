## MODIFIED Requirements

### Requirement: Operation transformation rules
The system SHALL implement OT transform rules for colliding block/text/data index operations (insert vs. insert, insert vs. delete, modify vs. modify, etc.) via `OperationsTransformer`. Where the result depends on which operation comes first, the order SHALL be the one the caller states (see "Explicit transform order"), not one inferred from revisions.

#### Scenario: Transforming two colliding operations
- **GIVEN** two operations that touch overlapping or adjacent indexes
- **WHEN** `OperationsTransformer` transforms one against the other
- **THEN** it returns an adjusted operation whose index/range accounts for the other operation's effect, per the OT rule for that combination of operation types

#### Scenario: Every pair of concurrent operations converges
- **GIVEN** any two operations `A` and `B` on the same document: text Insert, Delete and Modify, block Insert and Delete, and plugin data Modify
- **WHEN** one document applies `A` and then `B` transformed against `A` with the default order, and another applies `B` and then `A` transformed against `B` with `againstIsLater: true`
- **THEN** both documents hold the same blocks, text and plugin data, and the same formats except on text inserted concurrently with a formatting or deletion next to it (see the known limitation)

#### Scenario: Block inserted where another is deleted
- **GIVEN** client A inserts a block at index 1 while client B deletes the block at index 1, at the same revision
- **WHEN** the server processes the two operations in either order
- **THEN** the server and both clients keep A's block and lose the deleted one

**Known limitation**: inserted text takes the formats of its neighbour when it is applied, so formats on text typed at the edge of a concurrently formatted range, or next to concurrently deleted text, can differ between clients.

Implemented in `src/OperationsTransformer.ts`, validated by `src/OperationsTransformer.spec.ts`.

### Requirement: Plugin data operations
`CollaborationManager` SHALL translate a `PluginDataModifiedEvent` into a `Modify` `Operation` on its `PluginDataIndex`, with `payload` set to the new value and `prevPayload` to the previous value. `OperationsTransformer` SHALL shift a plugin data operation's block index against block insertions and removals the same way it does for data index operations, SHALL turn it into a `Neutral` operation when its block is removed, and SHALL resolve two concurrent writes to the same block, plugin and key the same way it resolves two concurrent writes to the same data key: the operation being transformed becomes `Neutral` when the caller states that the operation it is transformed against is the later of the two (`againstIsLater`). `OTClient` SHALL state so for a local operation the server has not acknowledged. A local operation SHALL count as unacknowledged for the whole round trip, not merely until it leaves for the server, so the client SHALL keep it among the operations an incoming one is transformed against until its acknowledgement arrives. The acknowledgement is what establishes the server's order: while it is outstanding, every remote operation the server delivers was ordered before the local one, and once it arrives, everything after it was ordered later. Writes to different blocks, different plugins or different keys SHALL be left untransformed, since one cannot shift another's position. An undo or redo stack entry SHALL lose to a remote operation on the same key, because the remote operation has already been applied to the document. Keeping it would leave an undo step that writes a value the document has moved on from, and whose recorded previous value is older still, so undoing a local write that a collaborator had overwritten would delete the collaborator's value. Transformation SHALL also accept a plugin data operation as the operation being transformed *against*, rather than rejecting its index kind. The `Modify` operation payload type SHALL admit any JSON value, including primitives.

#### Scenario: Local plugin data change becomes an operation
- **GIVEN** the local user changes `anchors.visible` on block 1 from `true` to `false`
- **WHEN** `CollaborationManager` handles the resulting event
- **THEN** it sends a `Modify` operation on `Index.pluginData(1, 'anchors', 'visible')` with `payload` `false` and `prevPayload` `true`, rather than logging an unknown event

#### Scenario: Inverting a plugin data operation
- **GIVEN** a plugin data `Modify` operation with `payload` `false` and `prevPayload` `true`
- **WHEN** `inverse()` is called
- **THEN** it returns a `Modify` operation on the same index with `payload` `true` and `prevPayload` `false`

#### Scenario: Transforming against a block insertion
- **GIVEN** a plugin data operation on block 2 and a concurrent block insertion at index 0
- **WHEN** the plugin data operation is transformed against the insertion
- **THEN** its index targets block 3

#### Scenario: A plugin data operation as the against-operation
- **GIVEN** any pending or stacked operation and a plugin data `Modify` operation to transform it against
- **WHEN** the transformation runs — as it does for pending operations on the client, for the undo/redo stacks on every remote plugin data event, and for conflicting operations on the server
- **THEN** it completes and returns an operation, rather than throwing an unsupported-index error

#### Scenario: A scalar payload
- **GIVEN** a plugin data change whose value is a boolean
- **WHEN** the operation is constructed
- **THEN** the payload type admits it, so scalar plugin data is representable in an operation

#### Scenario: Transforming against removal of its block
- **GIVEN** a plugin data operation on block 2 and a concurrent removal of block 2
- **WHEN** the plugin data operation is transformed against the removal
- **THEN** it becomes a `Neutral` operation

#### Scenario: Two clients write the same key concurrently
- **GIVEN** clients A and B both write `anchors.visible` on block 1, and the server applies A before B
- **WHEN** B receives A's operation while its own write is still unacknowledged
- **THEN** A's operation is transformed to `Neutral` on B, so B keeps the value the server will end up holding rather than being left on A's

#### Scenario: A collaborator writes while the local write is in flight
- **GIVEN** the local client has sent a write of `anchors.color` and is waiting for its acknowledgement
- **WHEN** a collaborator's write to the same key arrives before that acknowledgement
- **THEN** it is transformed to `Neutral` and not applied, since the server will apply the local write after it -- and a client's own operations are not echoed back to it, so nothing would restore the value the server ends up holding

#### Scenario: A collaborator writes once the local write is acknowledged
- **GIVEN** the local client's write of `anchors.color` has been acknowledged
- **WHEN** a collaborator's write to the same key arrives
- **THEN** it is applied, because the server ordered it after the local write

#### Scenario: Undoing a write a collaborator overwrote
- **GIVEN** the local user wrote `anchors.color` on block 0, and a collaborator then overwrote the same key
- **WHEN** the undo stack is transformed against the collaborator's operation
- **THEN** the entry is dropped, so undo reaches past it rather than writing a value that is gone and deleting the collaborator's

#### Scenario: Undoing a write to a key nobody else touched
- **GIVEN** the local user wrote `anchors.color` and a collaborator wrote `anchors.label` on the same block
- **WHEN** the undo stack is transformed against the collaborator's operation
- **THEN** the entry survives, because the two do not describe the same value

#### Scenario: Concurrent writes to different keys
- **GIVEN** a plugin data operation on `anchors.visible` and a concurrent one on `anchors.id` of the same block
- **WHEN** one is transformed against the other
- **THEN** it is returned unchanged, because the two do not describe the same value

### Requirement: Undo/redo stack rebasing against remote edits
The system SHALL maintain local undo/redo stacks (`UndoRedoManager`) and rebase (`transformStacks()`) them against incoming remote operations, dropping stack entries that become Neutral as a result. A remote operation SHALL count as later than every entry, except when the entry's inverse and the remote operation insert the same block (see "The same block is inserted once"): then the remote operation counts as earlier, so the entry is dropped. Each entry SHALL be rebased in the document it was recorded in: each stack is processed from the newest entry to the oldest. The entry's inverse is transformed against the remote operation with `againstIsLater: true`, and the inverse of the result becomes the new entry. The remote operation is then carried back past the entry, by transforming it against the entry's original inverse with the default order, before the next older entry is rebased against it. Once the carried operation becomes Neutral, older entries SHALL be left unchanged. The operations inside a batch entry SHALL be rebased the same way, in the order their inverses apply. The inverse of a text Insert SHALL be a Delete whose range covers the whole inserted text.

#### Scenario: Undo scope depends on overlap with remote edits
- **GIVEN** a local edit "world" was typed and debounced (committed to the undo stack)
- **WHEN** a remote insert of "hello" at index 0 arrives before the local user calls `undo()`
- **THEN** `undo()` removes only "world", leaving "hello" — because the stacks were rebased against the remote operation before the undo was applied

#### Scenario: Undo scope narrows when a remote edit lands inside a char-by-char batch
- **GIVEN** a local batch built from individual character inserts
- **WHEN** a remote insert lands inside that batch's range
- **THEN** only the portion of the batch not affected by the remote insert is undone

#### Scenario: Undo scope covers the whole insert when unbatched
- **GIVEN** a single (non-batched) local insert operation
- **WHEN** a remote insert lands inside its range
- **THEN** the entire local insert is undone as one unit

#### Scenario: Undo does not overwrite a collaborator's newer value
- **GIVEN** the local user set the plugin data key `anchors.color` of block 0 to `red` and then to `green`, as two undo steps, and a collaborator then set it to `blue`
- **WHEN** `undo()` is called
- **THEN** both entries have been dropped and the value stays `blue`; the same holds for a data value

#### Scenario: Older entries are rebased in their own document
- **GIVEN** the local user typed `a` into an empty paragraph, then typed `b` at position 0 as a separate undo step, giving `ba`
- **WHEN** a remote insert of `R` at position 1 arrives, giving `bRa`, and `undo()` is called twice
- **THEN** the first undo removes `b` and the second removes `a`, leaving `R`

#### Scenario: Redo after a remote edit
- **GIVEN** the two undos of the previous scenario, leaving `R`
- **WHEN** a remote insert of `S` at position 1 arrives, giving `RS`, and `redo()` is called twice
- **THEN** the text is `bRaS`

#### Scenario: Undoing a run of backspaces after a remote insert
- **GIVEN** the text `abcd`, where the local user removed `c`, `b` and `a` with Backspace as one batch, leaving `d`
- **WHEN** a remote insert of `Y` at position 0 arrives, giving `Yd`, and `undo()` is called
- **THEN** the text is `abcYd`: the restored characters stay together

#### Scenario: A collaborator has already restored the block
- **GIVEN** the local user changed block 0 and then deleted block 1, as two undo steps, another user deleted block 1 at the same time, and that user has restored it with undo
- **WHEN** `undo()` is called
- **THEN** the block isn't inserted again: its entry has been dropped, and the change of block 0 is undone

Implemented in `src/UndoRedoManager.ts`, validated by `src/UndoRedoManager.spec.ts`.

### Requirement: OT WebSocket client
The system SHALL provide `OTClient`, which performs a handshake with the OT server, serializes outgoing operations behind an acknowledgement gate, stamps each outgoing operation with the number of server operations the client has applied, and transforms incoming remote operations against the in-flight operation and every queued local operation, rebasing those local operations against the incoming one, before delivering it. It SHALL do so step by step over the pending operations, oldest first (the in-flight one, then the queued ones): rebase the pending operation against the incoming operation as transformed so far, then transform the incoming operation against that pending operation as it was before rebasing, and continue with the next.

#### Scenario: Serialized send with ack-gating
- **GIVEN** a local operation has been sent and is awaiting server acknowledgement
- **WHEN** a second operation is queued via `send()`
- **THEN** it remains queued and is not transmitted until the first operation's acknowledgement arrives, at which point the revision counter increments and the next queued operation is sent

#### Scenario: Stamping the base revision
- **GIVEN** the client has applied `n` server operations, counting the handshake revision, acknowledgements and remote operations
- **WHEN** it transmits a local operation
- **THEN** the message carries `rev: n`, so the server transforms it against exactly the operations the client has not seen, and the operation passed to `send()` is left without a revision

#### Scenario: Filtering and transforming incoming remote operations
- **GIVEN** a remote operation message arrives while a local operation is in flight and others are queued
- **WHEN** the message is processed
- **THEN** it is transformed against the in-flight operation and then each queued operation, each of those is rebased against it as transformed through the older ones, and it is surfaced via `onRemoteOperation`; if the transform reduces it to Neutral, the callback is not invoked; messages originating from the client's own `userId`, or of a non-`Operation` message type, are ignored outright

#### Scenario: Rebasing several pending operations
- **GIVEN** the text `hello`, a local Insert of `xx` at position 0 in flight, and local Inserts of `y` at position 3 and `z` at position 8 queued, giving `xxhyelloz`
- **WHEN** a remote Insert of `R` at position 2, based on `hello`, arrives
- **THEN** the remote Insert moves past `xx` to position 4 before it is compared with `y`, so `y` stays at position 3 and `z` moves to position 9, and the client and the server end with `xxhyeRlloz`

#### Scenario: Neutral remote operation still advances the revision
- **GIVEN** the server broadcasts a `Neutral` operation, or a remote operation is reduced to `Neutral` by the client's transform
- **WHEN** the message is processed
- **THEN** the client's revision counter advances as for any remote operation, and `onRemoteOperation` is not invoked

#### Scenario: Dropping a queued operation neutralized by rebasing
- **GIVEN** a queued local operation that becomes `Neutral` when rebased against an incoming remote operation
- **WHEN** it reaches the front of the queue
- **THEN** it is dropped instead of being sent, and the next queued operation is considered

#### Scenario: Concurrent clients converge
- **GIVEN** two clients insert text concurrently, at different positions or at the same position, including while one has an operation in flight and another queued
- **WHEN** the server has processed all operations and both clients have received them
- **THEN** both clients and the server hold the same text

#### Scenario: Cleanup
- **GIVEN** an active `CollaborationManager` with a connected `OTClient`
- **WHEN** `destroy()` is called
- **THEN** the WebSocket connection is closed and all model/event-bus listeners are unsubscribed

Implemented in `src/client/OTClient.ts`, `src/client/Message.ts`, `src/client/MessageType.ts`, validated by `src/client/OTClient.spec.ts` and `packages/ot-server/src/convergence.spec.ts`.

**Known limitation**: reconnect/retry on WebSocket disconnect is not implemented (`src/client/OTClient.ts` carries `@todo` markers for offline handling and retries); no test exercises reconnect behavior.

## ADDED Requirements

### Requirement: Explicit transform order
The system SHALL let the caller of `Operation.transform(against, againstIsLater)` state whether `against` is ordered before (default) or after the transformed operation, and SHALL NOT infer that order from revisions. When `against` comes earlier, a text Insert at the same position or a block Insert at the same index shifts after it, and a Modify of the same data value or the same plugin data key is kept. When `against` comes later, the Insert keeps its position and the Modify becomes `Neutral`.

#### Scenario: Server rebases an incoming insert at the same position
- **GIVEN** an Insert at position 0 and a history Insert at position 0
- **WHEN** the incoming operation is transformed against the history operation with the default order
- **THEN** it is shifted past the inserted text

#### Scenario: Client keeps a remote insert at the same position
- **GIVEN** a remote Insert at position 0 and an unacknowledged local Insert at position 0
- **WHEN** the remote operation is transformed against the local one with `againstIsLater: true`
- **THEN** its position is unchanged

#### Scenario: Two users insert a block at the same index
- **GIVEN** clients A and B each insert a block at index 1 at the same revision, and the server processes A's operation first
- **WHEN** both operations are processed and delivered
- **THEN** the server and both clients hold A's block at index 1 and B's block at index 2

### Requirement: The same block is inserted once
The system SHALL treat two block Inserts as conflicting when their blocks have the same id. This happens when several users restore one block with undo or redo, or move one block, because a move is a Delete and an Insert of the same block. The Insert ordered first SHALL win, whatever the indexes:
- When `against` comes earlier, the transformed Insert SHALL become `Neutral`.
- When `against` comes later, the transformed Insert SHALL replace the block `against` has inserted: it becomes a `BatchedOperation` of a Delete of that block and the original Insert, or `Neutral` if both have the same index and data.

Blocks without an id SHALL NOT conflict.

#### Scenario: Two users restore the same block at the same time
- **GIVEN** clients A and B have both deleted block `2` of a document with blocks `1`, `2` and `3`
- **WHEN** both call `undo()` before receiving the operation of the other, in either server order
- **THEN** the server and all clients hold one block `2` between `1` and `3`, and later operations are processed

#### Scenario: Two users restore different content of the block
- **GIVEN** client A deleted a block, and client B typed in it and deleted it before receiving A's operation
- **WHEN** both call `undo()` concurrently
- **THEN** the server and both clients hold the content restored by the operation the server processed first

#### Scenario: Two users move the same block
- **GIVEN** clients A and B concurrently move block `1` to different positions
- **WHEN** the server has processed all operations
- **THEN** the server and both clients hold one block `1`, at the position of the Insert the server processed first

#### Scenario: The restored block is edited
- **GIVEN** A has restored a block, and C has typed in it
- **WHEN** B, who has not received A's operation, restores the same block
- **THEN** the block is not replaced and keeps C's text on the server and all clients

### Requirement: A block insert survives a delete at the same index
The system SHALL return a block Insert unchanged when it is transformed against a Delete of the block at the same index, whatever the transform order. Other operations on the deleted block SHALL become `Neutral`, as before.

#### Scenario: Insert transformed against a delete at its index
- **GIVEN** a block Insert at index 1 and a block Delete at index 1
- **WHEN** the Insert is transformed against the Delete
- **THEN** it still inserts at index 1

### Requirement: A delete covers text inserted inside its range
The system SHALL, when a text Delete is transformed against an Insert strictly inside its range, extend the Delete's range by the inserted length and add the inserted text to its payload at the position it was inserted, so the payload always equals the text in the range.

#### Scenario: Insert inside a concurrently deleted range
- **GIVEN** the text `hello`, where client A deletes `ell` at [1, 4] and client B inserts `Q` at position 2 at the same revision, and the server processes B's operation first
- **WHEN** the server transforms A's Delete against B's Insert
- **THEN** the Delete has the range [1, 5] and the payload `eQll`, and the server and both clients end with `ho`

#### Scenario: Undoing an insert a collaborator typed into
- **GIVEN** the local user inserted `hello` as one operation, and a remote Insert of `world` at position 2 then arrived, giving `heworldllo`
- **WHEN** `undo()` is called
- **THEN** the text is empty

### Requirement: Insert against delete transforms by position
The system SHALL transform a text Insert against a text Delete by the Insert's start position only, and SHALL NOT trim its payload. An Insert at or before the start of the deleted range SHALL be returned unchanged, an Insert at or after its end SHALL move left by the deleted length, and an Insert strictly inside it SHALL become `Neutral`.

#### Scenario: Delete right after a concurrent insert
- **GIVEN** the text `hello`, where client A inserts `abc` at position 1 and client B deletes `ll` at [2, 4] at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's operation
- **THEN** the Insert keeps the payload `abc` and position 1, and the server and both clients end with `habceo`

#### Scenario: Long insert inside a concurrently deleted range
- **GIVEN** the text `hello`, where client A inserts `QQQQ` at position 2 and client B deletes `ell` at [1, 4] at the same revision
- **WHEN** the server processes the two operations in either order, and each client transforms the other's operation
- **THEN** the Insert becomes `Neutral` where it is transformed against the Delete, the Delete covers the inserted text where it is transformed against the Insert, and the server and both clients end with `ho`

### Requirement: Concurrent formatting with the same inline tool
The system SHALL treat two text Modify operations as conflicting when they address the same block, data key and inline tool and their ranges overlap, whether they format or unformat. When `against` comes later, the transformed operation SHALL lose the overlapping part of its range: it becomes `Neutral` if nothing is left, and a `BatchedOperation` of the two remaining parts if `against` is strictly inside its range. When `against` comes earlier, it SHALL be returned unchanged. Modify operations of different inline tools SHALL NOT affect each other. A `BatchedOperation` SHALL be treated as `Neutral` only when all of its operations are `Neutral`.

#### Scenario: Two users change the same link
- **GIVEN** a link on [0, 5], where client A sets its URL to `a.com` and client B sets it to `b.com` at the same revision, and the server processes A's operation first
- **WHEN** both operations are processed and delivered
- **THEN** the server and both clients end with `b.com` on [0, 5]

#### Scenario: Partly overlapping links
- **GIVEN** client A links [0, 5] to `a.com` and client B links [2, 8] to `b.com` at the same revision, and the server processes A's operation first
- **WHEN** both operations are processed and delivered
- **THEN** the server and both clients end with `a.com` on [0, 2] and `b.com` on [2, 8]

#### Scenario: The later link is inside the earlier one
- **GIVEN** client A links [0, 8] to `a.com` and client B links [2, 5] to `b.com` at the same revision, and the server processes A's operation first
- **WHEN** client B receives A's operation while its own is in flight
- **THEN** it applies `a.com` to [0, 2] and [5, 8] only, and the server and both clients end with the same three links

#### Scenario: Removing a link while its URL changes
- **GIVEN** a link on [0, 5], where client A removes it and client B changes its URL at the same revision
- **WHEN** both operations are processed and delivered
- **THEN** the server and both clients end with the result of the operation the server processed later

#### Scenario: Different inline tools
- **GIVEN** client A makes [0, 5] bold and client B links [0, 5] at the same revision
- **WHEN** both operations are processed and delivered
- **THEN** the server and both clients end with [0, 5] both bold and linked

#### Scenario: Undo after a collaborator changed the link
- **GIVEN** the local user linked [0, 5] to `a.com`, and a collaborator then changed the URL to `b.com`
- **WHEN** `undo()` is called
- **THEN** the entry has been dropped and the link keeps `b.com`

### Requirement: Transforming does not change its inputs
The system SHALL return a new operation from `Operation.transform()` and leave both the transformed operation and the one it is transformed against unchanged, including their `data`.

#### Scenario: Text insert transformed against an overlapping delete
- **GIVEN** an Insert and a Delete whose ranges overlap
- **WHEN** each is transformed against the other
- **THEN** the index, payload and revision of both original operations are the same as before

### Requirement: Neutral operations do not affect others
The system SHALL return an operation unchanged when it is transformed against a `Neutral` operation, whatever the index types and the transform order.

#### Scenario: Remote change after the local operation became Neutral
- **GIVEN** a local plugin data change on block 1 is in flight, and a remote deletion of block 1 turned it into `Neutral`, so the former block 2 is now block 1
- **WHEN** a remote change of the same plugin data key on the new block 1 arrives before the local operation is acknowledged
- **THEN** the remote change is returned unchanged by the transform and is applied; the same holds for a data value

### Requirement: Insert against insert transforms by position
The system SHALL transform a text Insert against a concurrent text Insert in the same input by comparing their start positions only, and SHALL NOT merge the other Insert's payload into the transformed one. If the other Insert starts earlier, the transformed Insert shifts right by the other payload's length; if it starts later, the transformed Insert is unchanged; if both start at the same position, the order given by `againstIsLater` decides.

#### Scenario: Concurrent insert inside a multi-character insert's range
- **GIVEN** the text `hello`, an Insert of `abc` at position 2 and a concurrent Insert of `Z` at position 3, both based on the same revision
- **WHEN** the `abc` Insert is transformed against the `Z` Insert
- **THEN** it still inserts `abc` at position 2, and applying both yields `heabclZlo`

#### Scenario: Concurrent insert before the transformed insert
- **GIVEN** an Insert of `abc` at position 3 and a concurrent Insert of `Z` at position 1
- **WHEN** the `abc` Insert is transformed against the `Z` Insert
- **THEN** it inserts `abc` at position 4 with its payload unchanged
