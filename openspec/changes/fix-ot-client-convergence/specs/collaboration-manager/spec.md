## MODIFIED Requirements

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
The system SHALL let the caller of `Operation.transform(against, againstIsLater)` state whether `against` is ordered before (default) or after the transformed operation, and SHALL NOT infer that order from revisions. When `against` comes earlier, an Insert at the same text position shifts after it and a Modify of the same data value or the same plugin data key is kept. When `against` comes later, the Insert keeps its position and the Modify becomes `Neutral`.

#### Scenario: Server rebases an incoming insert at the same position
- **GIVEN** an Insert at position 0 and a history Insert at position 0
- **WHEN** the incoming operation is transformed against the history operation with the default order
- **THEN** it is shifted past the inserted text

#### Scenario: Client keeps a remote insert at the same position
- **GIVEN** a remote Insert at position 0 and an unacknowledged local Insert at position 0
- **WHEN** the remote operation is transformed against the local one with `againstIsLater: true`
- **THEN** its position is unchanged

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

### Requirement: Transform order of the undo and redo stacks
The system SHALL treat a remote operation as later than every entry of the undo and redo stacks. `UndoRedoManager` SHALL transform the inverse of each entry against the remote operation with `againstIsLater: true` and store the inverse of the result, dropping the entry if it becomes `Neutral`. The inverse of a text Insert SHALL be a Delete whose range covers the whole inserted text.

#### Scenario: Undo does not overwrite a collaborator's newer value
- **GIVEN** the local user set the plugin data key `anchors.color` of block 0 to `red`, and a collaborator then set it to `blue`
- **WHEN** `undo()` is called
- **THEN** the overwritten entry is not undone, and the value stays `blue`; the same holds for a data value

#### Scenario: Undo after a remote insert at the same position
- **GIVEN** the local user typed `world` into an empty input, and a remote Insert of `hello` at position 0 then arrived
- **WHEN** `undo()` is called
- **THEN** the text is `hello`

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
