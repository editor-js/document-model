# Collaboration & Undo/Redo

## Architecture

`CollaborationManager` is a plugin (`@editorjs/collaboration-manager`) registered in `Core` during setup. It bridges `EditorJSModel` and `OTClient` (WebSocket client):

1. Subscribes to model change events and converts them into `Operation` messages sent over WebSocket.
2. Listens for incoming remote operations and applies them back to the model.
3. Passes local operations to its own `UndoRedoManager`, which batches rapid ones (500ms debounce window) into undo steps, and rebases its steps on remote operations.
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

### Data operations

Changes of block data are sent as operations on a `DataIndex`:

| Model event | Operation | Data |
|---|---|---|
| `DataNodeAddedEvent` | `Insert` | `payload: [node]`, or `[]` if the node holds `undefined` |
| `DataNodeRemovedEvent` | `Delete` | `payload: [node]`, the same way |
| `ValueModifiedEvent` | `Modify` | `payload` is the new value, `prevPayload` the previous one |

`toModelData(operation)` returns the data in the form `insertData` and `removeData` of the model accept.

Not every change is sent. What decides is whose change it is and what it adds:

| Event | Sent and recorded for undo |
|---|---|
| By another user, or without a `userId` (loading a document) | No |
| `DataNodeAddedEvent` marked `isInitialization`: data of a new block, or a default key registered by a tool | No, every client creates it on its own |
| Any other event of the local user | Yes |

So the server may not have a default key until someone changes it. It can still get one with a whole document or block: from the first client, or when a block is moved or its removal is undone. A document saved from an editor contains default keys too. Either way, a missing key means its default.

A data-key segment which is a non-negative integer is a position in an array, so object members can't have digit-only names. An operation is transformed against data operations in the same block by these rules:

- **An element inserted at `items.1`** moves operations at `items.1` and after it, and inside of these elements, to the next element. Two elements inserted at the same position go in the order of the operations.
- **An element deleted at `items.1`** moves operations after it to the previous element, and cancels operations at it and inside of it. An element inserted at `items.1` stays.
- **A write at a key** (`Modify`, or `Insert` outside of an array) replaces everything there, so it cancels operations under the key, and a `Delete` or a text operation at the key. The later of two writes at the same key wins.
- **An `Insert` without data** outside of an array, sent when a key is created without data, loses to anything written at the key or inside of it.
- **A `Delete` of an object member** cancels everything at the key and under it, except a write at the key, which creates it again.
- **A `Modify` of an array element** cancels operations inside of it and text operations at it. Inserting or deleting an element at the same position isn't affected.

Formatting is a text operation in these rules, although its type is `Modify`.

Undo never overwrites a later change of a collaborator. If they have changed data inside of a key, or deleted the key, steps which would write the whole key are dropped. Undoing the creation of a key, or redoing its removal, still removes everything in it, and repeating the step brings it back with the collaborator's changes. The same goes for blocks.

#### Rules for tools

- Address array elements with dots: `items.0.content`. A key with brackets is rejected.
- Register only defaults with `registerTextInputKey` and `registerValueKey`: registered keys aren't sent. Set what the user enters with the function `registerValueKey` returns, or with `api.blocks`. If you create a default with `api.blocks.createData`, pass `isInitialization: true`.
- Put initial array elements and text in the data of the block. A default with them throws, so register texts empty. If the array is missing, create its first element when the user starts to type.
- A missing key has to mean the same as its default value. Register missing keys both when the block changes and when an element is added.
- Create an element of an array as a whole: `items.0` with `{ content }`, not `items.0.content`. Undo removes only the key which was created, so an empty element would stay.
- Don't change data in response to a model event, for example in an `adapter:updated` listener, except to register defaults: the change could be another user's, and then every client would do it again. Make all related changes where you handle the user's action.
- Don't change data in the constructor of the tool.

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

`UndoRedoManager` in Collaboration stores `Operation` instances and inverts them for the OT pipeline. `undo` and `redo` take a function which applies an operation to the document, so the manager knows which changes are made by a step and doesn't record them again.

A remote operation rebases both stacks before it is applied, also if it changes nothing in the document. Only the newest entry leads to the current document, so each stack is processed from the newest entry to the oldest: the inverse of the entry is transformed against the remote operation, and the remote operation is carried back past the entry for the next one. The remote operation counts as later than every entry (except for an insert of the same block, see above), so undo never overwrites what a collaborator has changed since, and entries with nothing left to undo are dropped.

`BatchedOperation` groups rapid single-character inserts or deletes on the same data key into one logical edit for better history granularity. Insert operations are batched when each character is appended sequentially (`[0,0]`, `[1,1]`, `[2,2]`...). Delete operations are batched in two patterns: **backspace** where position decrements after each deletion (`[3,3]`, `[2,2]`, `[1,1]`...), or **forward delete** where position stays the same (`[0,0]`, `[0,0]`...).

When a user presses Cmd/Ctrl+Z or calls `api.document.undo()`, `DocumentAPI` dispatches a `UndoCoreEvent`. `CollaborationManager` listens first and immediately calls `preventDefault()` to take over undo/redo handling, forwarding the operation through the OT server (if connected). Core's `UndoRedoManager` also listens but only processes undo if not prevented by an earlier handler.

→ [`diagrams/undo-redo-flow.mmd`](diagrams/undo-redo-flow.mmd)

_Rapid edits are merged into one logical batch; undo/redo replay inverses of that effective operation._
