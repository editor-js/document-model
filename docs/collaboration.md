# Collaboration & Undo/Redo

## Architecture

`CollaborationManager` is a plugin (`@editorjs/collaboration-manager`) registered in `Core` during setup. It bridges `EditorJSModel` and `OTClient` (WebSocket client):

1. Subscribes to model change events and converts them into `Operation` messages sent over WebSocket.
2. Listens for incoming remote operations and applies them back to the model.
3. Batches rapid operations (500ms debounce window) and forwards completed batches to its own `UndoRedoManager`.
4. On `CoreEventType.Ready`, connects to the OT server if server config is provided.

## Operational transformation

`Operation.transform(against, againstIsLater = false)` returns the operation as it should be applied after `against`. The caller states the order of the two:

- `false` (default): `against` comes earlier. Used by the server for its history, and by the client to rebase its pending operations.
- `true`: `against` comes later. Used by the client for an incoming operation against its pending ones, and by the undo/redo stacks against a remote operation.

The order decides conflicts: text or blocks inserted at the same position go in that order, and the later of two writes to the same value, or of two formattings of the same characters with the same inline tool, wins. Applying `A` and then `B` transformed against `A` gives the same document as applying `B` and then `A` transformed against `B` with `true`.

`OTClient` keeps the number of server operations it has applied, and sends it with each operation as `rev`. Operations the server has not acknowledged yet, including the one in flight, are pending. When a remote operation arrives, the client goes through the pending ones, oldest first. For each of them:

- **Step 1**: transform the pending op against the incoming op, so it stays valid on top of the new server state.
- **Step 2**: transform the incoming op against the pending op as it was before step 1, and continue with the next one.

Two operations can insert the same block: several users restore it with undo or redo, or move it (a move is a `Delete` and an `Insert` of the same block). The first one the server processes wins. The later one becomes `Neutral`, and its author's client replaces its block with the winner's, unless both are the same. If the replaced block was edited before the server replied, that edit is lost. An undo entry which would insert a block a collaborator has already inserted is dropped.

The result is applied locally. A pending op which has nothing left to change becomes `Neutral`, and is dropped instead of being sent.

One case can still differ between clients: text typed at the edge of a range another user formats, or next to text another user deletes, takes the formats of its neighbour at the moment it is applied. The text converges, but its formats may not.

→ [`diagrams/collaboration-ot-flow.mmd`](diagrams/collaboration-ot-flow.mmd)

_Handshake, local send/ack path, remote OT transform path, then local apply._

## Wire protocol

`OTClient` and `OTServer` exchange JSON messages over WebSocket. Every message has the shape:

```json
{ "type": "<MessageType>", "payload": { ... } }
```

### Message types

| `type` | Direction | Payload fields | Description |
|---|---|---|---|
| `Handshake` | Client → Server | `document` (DocumentId), `userId`, `rev`, `data?` (EditorDocumentSerialized) | Connect to a document. Client sends its current state on first connect. |
| `Handshake` | Server → Client | `document`, `userId`, `rev`, `data?` | Server echoes back. If the server already has the document, `data` contains the authoritative state and the client should call `initializeDocument(data)`. Edits made before this reply are dropped then, and sent otherwise. |
| `Operation` | Client → Server | Serialized `Operation` (`type`, `index`, `data`, `userId`, `rev`) | A local operation to apply. |
| `Operation` | Server → All clients | Serialized transformed `Operation` | Server broadcasts the transformed operation to every client in the document room (including the author — the author's copy serves as an ack). |

### Server-side OT

`OTServer` maintains one `DocumentManager` per `documentId`. On receiving an `Operation`:
1. If `operation.rev` is ahead of the server's current revision the operation is rejected (WebSocket closed with code `4400`).
2. Conflicting operations (all ops with `rev >= operation.rev`) are fetched and the incoming op is transform-reduced through them.
3. The transformed op is applied to the server's `EditorJSModel` copy and the revision counter is incremented. A `Neutral` op changes nothing, but still takes a revision.
4. The transformed op, with the revision it was applied at as `rev`, is broadcast to all clients in the document room.

An operation which can't be applied, for example an edit of a missing block, is rejected: it takes no revision, nothing of it stays in the document, and only its sender's connection is closed with code `4400`. The same goes for a message the server can't parse or handle.

Operations are processed sequentially per document — `DocumentManager` queues them so a new op always awaits the previous one.

## Undo / Redo

There are two undo/redo systems:

### Single-user undo/redo (`@editorjs/core`)

`UndoRedoManager` in Core listens to document model events directly, groups consecutive changes by a 500ms debounce window, and stores logical steps on stacks.

Undo/redo inverts and re-applies the stored events while suppressing re-record to avoid stack pollution.

This manager respects `UndoCoreEvent` and `RedoCoreEvent` — if either event's `defaultPrevented` is true, the manager skips the operation, allowing other handlers (like `CollaborationManager`) to take precedence.

### Collaborative undo/redo (`@editorjs/collaboration-manager`)

`UndoRedoManager` in Collaboration stores `Operation` instances and inverts them for the OT pipeline.

A remote operation rebases both stacks. Only the newest entry leads to the current document, so each stack is processed from the newest entry to the oldest: the inverse of the entry is transformed against the remote operation, and the remote operation is carried back past the entry for the next one. The remote operation counts as later than every entry (except for an insert of the same block, see above), so undo never overwrites what a collaborator has changed since, and entries with nothing left to undo are dropped.

`BatchedOperation` groups rapid single-character inserts or deletes on the same data key into one logical edit for better history granularity. Insert operations are batched when each character is appended sequentially (`[0,0]`, `[1,1]`, `[2,2]`...). Delete operations are batched in two patterns: **backspace** where position decrements after each deletion (`[3,3]`, `[2,2]`, `[1,1]`...), or **forward delete** where position stays the same (`[0,0]`, `[0,0]`...).

When a user presses Cmd/Ctrl+Z or calls `api.document.undo()`, `DocumentAPI` dispatches a `UndoCoreEvent`. `CollaborationManager` listens first and immediately calls `preventDefault()` to take over undo/redo handling, forwarding the operation through the OT server (if connected). Core's `UndoRedoManager` also listens but only processes undo if not prevented by an earlier handler.

→ [`diagrams/undo-redo-flow.mmd`](diagrams/undo-redo-flow.mmd)

_Rapid edits are merged into one logical batch; undo/redo replay inverses of that effective operation._
