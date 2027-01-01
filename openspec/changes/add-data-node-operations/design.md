## Context

The v3 List tool keeps its items in one flat array inside a single block:

```ts
{ style, start?, counterType?, items: [{ content: Text, depth: number, checked?: boolean }] }
```

Every List interaction becomes one of three model calls on that array: `createDataNode('items.N', …)`, `removeDataNode('items.N')`, or `updateValue('items.N.depth' | 'items.N.checked', …)`. The model already supports them. `BlockNode.createDataNode` splices when the parent is an array, `removeDataNode` splices it out, and `ValueNode.update` emits `ValueModifiedEvent` with `{ value, previous }`. What is missing is everything downstream of the event: attribution, operations, transforms and replay.

Two undo managers consume model events. `core`'s `UndoRedoManager` records raw event payloads and replays their inverse through `EditorJSModel.insertData` / `removeData` / `modifyData`. `collaboration-manager`'s records `Operation`s and cancels core's with `preventDefault()`. Both replay through the same three model methods, and so does `ot-server`'s `DocumentManager`. Fixing those methods once fixes undo in all three places.

## Goals / Non-Goals

**Goals**
- Data-node insert/delete and value modify on any block reach peers, are applied by `ot-server`, and can be undone and redone locally.
- Concurrent structural edits in the same array converge, including text edits inside a shifted element.

**Non-Goals**
- Re-keying model listeners or `InputsRegistry` after an array splice (a separate change, see proposal).
- Core undo of edits inside array items shifted by a splice. It depends on the re-keying change (D7).
- Grouping several operations into one undo step in collaboration mode.
- Fixing the client/server protocol (revision stamping, in-flight rebasing, explicit transform order). That is `fix-ot-client-convergence`, which this change depends on.

## Decisions

### D1. Initialization events are marked, not removed

`BlockNode#initialize` calls `createDataNode` once per top-level key. The resulting `DataNodeAddedEvent`s are the only signal `BlockToolAdapter` gets to dispatch `KeyAddedEvent`, which tools such as Paragraph use to create their inputs data-first. They must keep flowing. But they duplicate the `BlockAddedEvent` that precedes them. Turning them into operations would make every block insert also send N data-node inserts, and redo would throw `AlreadyExistingKeyError`.

`DataNodeAddedEvent` therefore gets a boolean marker, `detail.isInitialization`. `BlockNode` sets it for events dispatched from `#initialize`, and for default keys registered by tools (D9). `CollaborationManager` and core's `UndoRedoManager` skip marked events entirely: no operation, no undo entry and no transform of the undo stacks. `BlockToolAdapter` does not look at the marker.

The marker would be lost when the event bubbles. Every layer of the model re-creates a child's event with a wider index, and each does it differently:

- `BlockNode#listenAndBubbleTextNodeEvent` calls `new ctor(index, event.detail.data)`, without a `userId`.
- `BlockNode#listenAndBubbleValueNodeEvent` and `#listenAndBubblePluginDataEvent` construct a `ValueModifiedEvent` / `PluginDataModifiedEvent` by name, with the `userId` read from `getContext()`.
- `EditorDocument#listenAndBubbleBlockEvent` calls `new ctor(completeIndex, event.detail.data)`, without a `userId`.
- `EditorJSModel#listenAndBubbleDocumentEvents` calls `new ctor(index, event.detail.data, userId)`, with the `userId` read from `getContext()`.

Passing a fourth argument through a generic constructor call would pass it to every event class.

`DataNodeAddedEvent` takes the marker as a fourth constructor parameter, after `userId`: `(index, data, userId, isInitialization = false)`. Other event classes are unchanged. `BaseDocumentEvent` gains `withIndex(index, userId = this.detail.userId)`, which returns an event of the same class with the new index and `userId` and the same action and data. By default it calls `new ctor(index, data, userId)`. A class with extra detail fields overrides it, and `DataNodeAddedEvent` does so to keep `isInitialization`.

`withIndex` becomes the only way the model re-dispatches a child's event: all five sites above call `event.withIndex(…)`. The `BlockNode` and `EditorDocument` sites keep the event's own `userId` (the default), and `EditorJSModel` passes the context `userId`, as now. An event dispatched outside of any call, like the ones of `BlockNode#initialize` in a microtask, keeps the `userId` it was created with. This also stops `BlockNode` and `EditorDocument` from dropping `userId` on the way up. The next event class with an extra field only overrides `withIndex`, instead of adding an `instanceof` check at each site.

`CaretManager`'s `CaretManagerCaretUpdatedEvent`, re-dispatched in `EditorJSModel`'s constructor, is not a `BaseDocumentEvent` and has no index, so it keeps its constructor call. The `internal-node-ids` change (#213) changes how the `BlockNode` sites compute the key; it only changes the index passed to `withIndex`.

*Alternatives*: a separate `DataNodeInitializedEvent` class would make every adapter-side consumer map two classes to `KeyAdded`. Keeping the no-`userId` quirk would leave it impossible to tell an initialization event from a genuine one, and D2 removes the quirk anyway.

### D2. Explicit `createDataNode` dispatches synchronously

The microtask in `createDataNode` exists only to order initialization events after `BlockAddedEvent`. It is kept for `#initialize` only. A call on an already constructed block dispatches synchronously, so `EditorJSModel` reads the `userId` from the live `WithContext` frame, as it does for every other event.

### D3. Operation shapes

| Model event | Operation | `index` | `data` |
|---|---|---|---|
| `DataNodeAddedEvent` (not initialization) | `Insert` | `DataIndex` | `{ payload: [subtree] }` |
| `DataNodeRemovedEvent` | `Delete` | `DataIndex` | `{ payload: [subtree] }` |
| `ValueModifiedEvent` | `Modify` | `DataIndex` | `{ payload: value, prevPayload: previous }` |

`subtree` is the event's `BlockNodeDataSerializedValue`. When it is `undefined`, as for a key created without data, the payload is an empty array: JSON turns `[undefined]` into `[null]`, and peers would get `null` where the author has nothing. Wrapping the subtree in a one-element array keeps `InsertOrDeleteOperationData.payload` `ArrayLike`, matching block operations (`[BlockNodeSerialized]`). It also means the text transformer's `payload.length` reads never see an arbitrary object. `ModifyOperationData.payload` / `prevPayload` already accept any JSON value (`depth: 2`, `checked: false`).

The model's `insertData` / `removeData` take the raw subtree for a `DataIndex`. A single exported helper, `toModelData(operation)`, unwraps `[subtree]` for a `DataIndex` Insert/Delete (an empty array gives `undefined`) and returns `payload` unchanged otherwise. `CollaborationManager.applyOperation` and `ot-server`'s `DocumentManager#applyOperationToModel` both call it, so there is one source of truth for the shape.

`BatchedOperation.canAdd` already returns `false` for non-text indexes, so each data operation is its own undo step.

### D4. Model replay semantics for `DataIndex`

- `modifyData(DataIndex, { value })` calls `updateValue(blockIndex, dataKey, value)`. It creates the node if it is absent, as `updateValue` already does. If the key holds something other than a value (an object, an array or a `Text`), `updateValue` throws, so `modifyData` replaces that node with a value node, which emits `DataNodeRemoved` and then `DataNodeAdded`. It constructs the `ValueNode` itself and doesn't pass the raw value to `createDataNode`: a value can be a plain object or an array, and `createDataNode` would map that into a subtree with a node per member. The `DataNodeAdded` event carries the node's `serialized` form, which marks an object as a value, so peers create a `ValueNode` too. D6 treats a `Modify` as a write that replaces whatever is at its key, so this happens when a peer creates an object at `K` while another sets `K` to a value. On the server a throw here would get the operation rejected and its author disconnected. The direct `updateValue` API keeps throwing.
- **A value that didn't exist.** `updateValue` on a missing key creates a `ValueNode` holding `undefined` and emits only `ValueModified`, so the first change of an optional field (List's `checked?`) has `previous: undefined`. Undoing it sets the value back to `undefined` and keeps the node; it does not remove the node. A `ValueNode` holding `undefined` is dropped when the document is serialized to JSON, so the key isn't in the saved data, as before the change. Objects and arrays the change has created around the key stay (see Risks). On the wire, `JSON.stringify` drops an `undefined` `payload` or `prevPayload`, and the receiver reads it back as `undefined`, which is the same value. Removing the node instead would turn the undo of a `Modify` into a `DataNodeRemoved`, a different operation type with its own transform rules.
- **A key holding `undefined` counts as missing.** The empty node stays in the model, but JSON drops it: a client that loads the document from `ot-server`, or receives a subtree with such a field in it, doesn't have the key. So whether the node exists can't decide anything, because clients would decide differently. On `main`, `createDataNode` throws `AlreadyExistingKeyError` on such a key, although `BlockToolAdapter`, which checks `getData(…) !== undefined`, sees it as missing. A List tool that registers `items.N.checked` when switching to the checklist style would throw after an undo, and so does registering a value key twice without initial data. `createDataNode` now fills the key and dispatches `DataNodeAdded`; if the new data is `undefined` too, it does nothing. `BlockToolAdapter` stays as it is, and `removeKey` keeps skipping such a key. This applies to object keys: an array element holding `undefined` is still an element.

  *Alternative considered: a `BlocksAPI.hasData` that reports an empty node as existing.* Rejected: clients would get different answers for the same document. The author, who has the empty node, wouldn't create the default (D9), while a client that loaded the document would, and the two would differ.
- **A key inside of such a key.** It counts as missing for its members too: a write at `meta.url` while `meta` holds `undefined` creates `meta` as an object, as on a client that doesn't have `meta`. This applies to `createDataNode`, `insertData`, `updateValue`, `modifyData` and `insertText`. A write inside of any other value or of a text throws `InvalidParentError`, and so does a write to an array at a key that isn't a position, such as `items.name`. Without the check the new member would be set on the internal node object, or on the array itself, and lost, while its event would still be sent.
- `insertData(DataIndex, subtree)`:
  - when the parent is an array, it splices, as `createDataNode` does now. A position past the end becomes the end, and the event carries the actual position: otherwise clients that insert concurrently would put the elements at different places. `updateValue` and `insertText` don't do this (see Risks);
  - when the key already holds the same data, it does nothing. Redo of a step whose tool has already created the same key would otherwise re-create its input and send a Delete and an Insert;
  - when the key does not exist, or holds `undefined`, it creates the node through `createDataNode`, which fills an empty key as described above. Replacing the empty node would emit a `DataNodeRemoved` that a client without the node doesn't emit;
  - when the key holds anything else outside an array, it replaces the existing node. This emits `DataNodeRemoved` and then `DataNodeAdded`.

  In every replace, `modifyData` included, the new node is put in place before either event is dispatched. Otherwise the key would be missing while `DataNodeRemoved` is dispatched: a tool that creates its missing keys would create it at that moment, and adding the new node would throw `AlreadyExistingKeyError`.
  
  The direct `createDataNode` API keeps throwing `AlreadyExistingKeyError` for a key that holds something. Only the replay path replaces.

  A listener can change, move or remove the new node while `DataNodeRemoved` is dispatched. `DataNodeAdded` then carries the current data and key of the node, or isn't dispatched if the node is no longer in the block, because its removal has already been reported. The initialization events of a new block carry the current data for the same reason.

  A replace happens when a write is applied over a key that exists. Usually the write is remote: for example, two users create `K` at the same time and the later Insert replaces the earlier one. A plugin can also cause one locally, through `document.insertData` or `document.modifyData`.

  A local replace is sent and recorded as a Delete and an Insert. Undoing it reverts the Insert first, which removes the new node, and then the Delete, which restores the old one. Here these are two undo steps, like any two data operations (D3), and the key is missing between them. The undo grouping change (#201) would make them one step; nothing here relies on it.

  A received operation which replaces a node rebases the undo stacks once (D8). But a local replace is two events, so it is sent as a Delete and an Insert, and other clients rebase against both. This is intended: at an object key, under D5 and D6, transforming against "Delete `K`, then write `K`" gives the same result as against "write `K`" alone. Operations under `K` become `Neutral` either way, a write at `K` loses to the replace either way (an entry that writes at `K` is dropped at the Delete, see D8), and a Delete at `K` becomes `Neutral` either way. At an array position the two differ, because the Delete and the Insert also act on the element's position. Documents still converge, but an undo entry at that position can be dropped, or restored one position too early. Only a direct `document.modifyData` call on an element that isn't a value causes this, so it is accepted. The cost of a replace is a `KeyRemoved` / `KeyAdded` pair for adapters, which recreates the input. A dedicated replace event isn't worth a new event type across `model-types`, `sdk` and `core`.
- `removeData(DataIndex)` is unchanged (`removeDataNode`).

Replacing on insert is what lets two concurrent creations of the same object key converge (D6). Without it, `ot-server` throws on the second one.

### D5. Array positions in the transformer

The transformer has no model, so it reads array positions from the key: **a path segment that is a non-negative integer addresses an array element.** This matches `keypath.insert` / `remove` and `renumberKeys`, which already treat numeric segments as array indices. Object keys made only of digits are not supported for array semantics. A tool must not use them, and the spec says so.

Positions are written only as dot segments: `items.0.content`, not `items[0].content`. The keypath helpers split on dots, so a bracket key never reaches the array: typing at `items[2].content` creates a separate top-level key `items[2]`, even without collaboration. `createDataKey` therefore throws on a key that contains `[` or `]`. Converting such a key to dots would hide the mistake: the tool would register `items[0].content` and get `KeyAdded` for `items.0.content`. Keys that come from outside are checked the same way: `Index.parse` checks the key of an operation, and `EditorDocument.initialize` checks all keys of a document before it clears the current one, so a wrong key can't leave a half-loaded document.

Keys come from other users, so the keypath helpers read and write own properties only. Otherwise an operation at `__proto__.x` would change `Object.prototype` of the server.

For an operation `against` at `P.i` (prefix `P`, last segment the integer `i`) and an operation `op` whose key (`DataIndex.dataKey` or `TextIndex.dataKey`) is `P.j` or `P.j.rest`, in the same block:

| `against` | `op` relation | Result |
|---|---|---|
| Insert at `P.i` | `j > i` | `j → j+1` |
| Insert at `P.i` | `j == i`, anything except an Insert at exactly `P.i`: a deeper key (`P.i.rest`), or a Delete, `Modify` or text operation at exactly `P.i` | `j → j+1` (the element moved) |
| Insert at `P.i` | `j == i`, `op` is an Insert at exactly `P.i` | tie-break (below) |
| Delete at `P.i` | `j > i` | `j → j−1` |
| Delete at `P.i` | `j == i`, `op` is an Insert at exactly `P.i` | unchanged |
| Delete at `P.i` | `j == i`, anything else (same element or inside it) | `Neutral` |
| any | `j < i`, or `op` key outside `P` | unchanged |

For an operation `against` that deletes a key `K` whose last segment is **not** an integer (an object member), any `op` at `K` or under `K.` becomes `Neutral`, except a write (an Insert or a `Modify`, see D6) at exactly `K`, which re-creates it and is unchanged.

Prefixes nest: `P` itself may contain array segments (`rows.2.cells.0`). Only the segment at depth `|P|` is compared and rewritten. A text operation keeps its `textRange` and only its `dataKey` is rewritten (a `TextIndex` with the new key).

**Tie-break for two Inserts at the same array position.** This uses the explicit order argument from `fix-ot-client-convergence`, `op.transform(against, againstIsLater)`. `op` shifts to `i+1` iff `against` comes earlier (`againstIsLater` is false). Revisions are not consulted: entries of the undo stacks are built from model events and have none. All three paths give the same order:

- *Server.* Incoming `A` is reduced through history op `B` (default order), so `A` shifts. `B` stays at `i` and `A` goes to `i+1`.
- *Author of `A`.* `OTClient` transforms incoming `B` against its unacknowledged `A` with `againstIsLater: true`, so `B` stays at `i`. The local `A` moves to `i+1` because the model splices, and the client rebases `A` against `B` with the default order. The result is the same order.
- *Undo stacks.* The remote operation counts as later than every entry (D8). Undoing a local insert is a Delete, which shifts past a remote insert at the same position. Undoing a local delete is an Insert, which keeps its position, so the restored element lands in front of the remote one.

### D6. Conflicting writes on the same or overlapping keys

A *write* here is a `Modify` on a `DataIndex`, or an `Insert` on a `DataIndex` whose last segment is not an integer, which replaces whatever is at that key (D4). Formatting is also a `Modify`, but on a `TextIndex`: it counts as a *text operation*, like a text insert or delete, here and in D5. An Insert at an array position doesn't replace anything and follows D5. Two keys *overlap* when one equals the other or is a prefix of it by whole segments (`meta` and `meta.url`, but not `meta` and `metadata`). When the other operation is an Insert or a Delete at an array position, D5 alone decides what shifts and what becomes `Neutral`. The rules below apply to any other data operation, and compare the keys as they are. Checking overlap after a shift would be wrong: a Delete at `items.1` moves an edit in `items.2` to `items.1`, where it would look like an edit in the deleted element.

Overlapping operations are resolved by depth, and every rule gives the same result whichever operation is transformed against the other:

- **The shallower key wins.** A write or a Delete at a key replaces or removes the whole subtree, so it wins over any operation under that key, regardless of order. An `op` under the key (`Insert`, `Delete`, `Modify` or a text operation) becomes `Neutral` when transformed against it. The operation at the shallower key, transformed against one under its key, is returned unchanged. The Delete half is D5's object-member rule; the write half is new.
- **At the same key, a write wins over anything that isn't a write.** A Delete or a text operation at exactly the key of a write becomes `Neutral` when transformed against the write, in either order, and the write transformed against it is returned unchanged. For a Delete, this is the other direction of D5's exception, where a write at the deleted key is kept. Without it, the deleting client keeps the node the server removed, or the writing client loses the node the server kept.
- **Two writes at the same key.** Last-writer-wins in server order: `op` becomes `Neutral` iff `against` comes later (`againstIsLater`). Otherwise `op` is kept and applied after `against`. This is the rule `fix-ot-client-convergence` sets for values. With replace-on-insert (D4), it also covers two Inserts creating the same object key.
- **An Insert without data loses to everything written.** Creating a key without data sends an `Insert` with an empty payload. The key still counts as missing (D4), so there is nothing to win with: the `Insert` becomes `Neutral` against a write or a text operation at its key or inside of it, and these are returned unchanged against it, in either order. A Delete inside of the key is the exception: both are returned unchanged. Otherwise a tool that registers `caption` would erase the caption another user has just set. Two such Inserts at one key follow the rule for two writes, and if one is inside of the other's key, the inner one becomes `Neutral`, and a Delete at the key becomes `Neutral` as usual.
- **Two Deletes at the same key.** The one transformed becomes `Neutral`, as in D5.
- **Array positions.** When the key's last segment is an integer, the same-key rules above apply only between two `Modify` operations (last-writer-wins) and between a `Modify` and a text operation (the text operation becomes `Neutral`). An Insert or a Delete at `P.i` acts on the element's position, not on its value, so D5 decides:
  - *Insert and `Modify`*: the Insert is returned unchanged, and the `Modify` shifts to `i+1` with its element.
  - *Delete and `Modify`*: the Delete is returned unchanged, and the `Modify` becomes `Neutral`. Keeping the `Modify`, as for object keys, would write to the next element, which has moved to `i`.

For example, X inserts `meta = {url: 'a'}` while Y deletes `meta`. In either server order, everyone ends with `{url: 'a'}`.

- *Server takes X first.* Y is transformed against X and becomes `Neutral`; client X ignores the broadcast. Client Y transforms incoming X against its unacknowledged Y, and X stays unchanged, re-creating `meta`.
- *Server takes Y first.* X is transformed against Y and stays unchanged. Client Y applies X after its acknowledgement. Client X transforms incoming Y against its unacknowledged X, and Y becomes `Neutral`.

The same walk-through holds for X inserting `meta` while Y inserts `meta.url = 'b'`, with Y's write under the key instead of a Delete at it.

*Alternative*: last-writer-wins across levels, where an earlier ancestor write is kept and a later descendant write is applied inside it. That gives the descendant write a chance to win, but the client that sent the descendant write must then patch the incoming ancestor payload with its own write. For a text operation under the key, that means applying a text operation to a serialized subtree, which the transformer can't do without a model. The rules above need no payload rewriting and match how D5 treats deleted members.

Every new rule is added to the existing `#transformAgainstDataOperation` branch, which `#applyTransformation` already dispatches to for any `DataIndex` `againstOp`. Text operations stop being returned unchanged there. Data operations transformed against *text* operations, and anything transformed against *block* operations, keep their current rules: `DataIndex` already has `withBlockIndex`.

### D7. Undo/redo

`Operation.inverse()` already swaps Insert ↔ Delete with the same payload and swaps `payload` / `prevPayload` for Modify. With D3 and D4 in place, collaboration undo needs no new code to invert a data operation. Rebasing and repeating steps do need it (D8). Core's `UndoRedoManager` replays `event.data` for Added/Removed (the raw subtree, which matches the model) and inverts Modified, so it works once D1 (skip the marker), D2 (attribution) and D4 (`modifyData`) are in place, for nodes that haven't moved. Block events are the exception: they carry a single block, while `insertData` and `removeData` take a list for a `BlockIndex`, so on `main` undoing an added or a removed block throws. `UndoRedoManager` wraps the block in an array. #221 makes the same change. It is single-user and key-based by design: it ignores remote events and doesn't rebase anything, which is correct for local LIFO undo only as long as each recorded event carries the node's current key. After an array splice, nodes keep reporting the key they were created with, so core undo of edits inside shifted array items depends on the re-keying change.

Collaboration undo also depends on the stacks being rebased correctly against remote operations (D8).

### D8. Data operations use the stack rebasing of `fix-ot-client-convergence`

`fix-ot-client-convergence` rebases the undo and redo stacks from the newest entry to the oldest, with the remote operation as the later one, and carries that operation back past each entry. Data operations need it too. With two local inserts at `items.0` and then a remote insert at `items.1`, transforming both entries against the same remote operation would leave both at `items.0`, and the second undo would delete the remote element. It calls the D5 and D6 transforms. This change adds the rules below.

**Undo never overwrites a collaborator's newer value.** This follows from the same order. The local user sets `checked` to `true`, a collaborator sets it to `false`, and the local entry becomes `Neutral` and is dropped, together with older entries for the same value. The rule holds for data values and for object keys: undoing a Delete of `meta` after a collaborator re-created it leaves the collaborator's `meta`.

The transform rules alone aren't enough for it in two cases. They decide between *concurrent* operations, where a write at `K` wins over a Delete at `K` and over anything under `K`. An undo entry isn't concurrent: its user has already seen the collaborator's change, and undoing would overwrite it. So before transforming an entry, `UndoRedoManager` checks what undoing it would write at an object key `K`:

- **The collaborator has changed something under `K`, or typed or formatted text at `K`.** For example, the user deleted `meta`, and the collaborator then set `meta.url`, which created `meta` again. The entry is dropped. Older entries at and under `K` refer to data that is gone, so they are rebased against a write at `K` and dropped too.
- **The collaborator has deleted `K`.** For example, the user changed `style`, and the collaborator then deleted it. The entry is dropped, and the Delete goes on to older entries unchanged, so neither they nor a half of a local replace bring `K` back.

Array positions don't need this, because their operations act on positions (D5).

The same goes for a key created with no data. It counts as missing (D4), so a collaborator who writes inside of it has created it, and undo must not remove it.

`CollaborationManager` rebases the stacks against the received operation itself, and ignores the events of its author while it applies the operation. If both users write the same data at `K`, the model has nothing to change and dispatches nothing, but the data belongs to the collaborator too then, and undo has to keep it. The stacks are rebased before the operation is applied: what a tool changes in response to it is recorded in the document that already has it. The document can also be changed by someone else without an operation: `blocks.render()` and `blocks.clear()` have no `userId`, and API calls accept another user's one. `CollaborationManager` itself renders the server's document when it connects. The stacks are rebased against the events of these changes, otherwise undo would change the wrong place in the new document.

Removing a whole key is different: undoing its *creation*, or redoing its *removal*, removes it together with what a collaborator has changed inside, as with blocks. Undoing or redoing once more restores it with these changes: when a step removes a node or a block, `UndoRedoManager` replaces the recorded data with what has actually been removed. The other steps have been rebased against the collaborator's changes, so with the data as it was recorded they would point to positions which don't exist, and `redo()` would throw. Blocks had the same problem on `main`.

*Alternative considered: rebase the recorded data itself.* Rejected: that means applying operations to a serialized subtree, which the transformer can't do without a model.

### D9. Default keys that tools register are neither sent nor recorded

D1 marks the `DataNodeAddedEvent`s of `BlockNode#initialize`. That doesn't cover the keys a block tool registers for itself with `adapter.registerTextInputKey()` / `registerValueKey()`. When the key is missing, the adapter creates it with `api.blocks.createData()`, attributed to the local user. It happens in two cases:

- **A block is added with partial data.** `BlockRenderer` constructs the tool synchronously in its `BlockAdded` listener, and tools such as Paragraph and Header register their keys in the constructor. Enter at the start or end of a block inserts `data: {}`, and a loaded or remote document may lack keys.
- **The data of an existing block changes.** List registers `items.N.checked` when `style` becomes checklist. When another user has changed it, the tool of every client does this as its own local user.

Recorded and sent as local changes, such keys break four things:

- **Undo and redo of Enter.** Enter at the end of a paragraph records `BlockAdded`, then the tool's `DataNodeAdded` for `text` as a step of its own. The first undo removes the new block's input and leaves an empty block without it. Redo adds the block, the tool creates `text` again, and replaying the recorded `DataNodeAdded` goes through `insertData`, which D4 makes replace the existing key.
- **Remote blocks and changes.** The local tool's key clears the redo stack, records an undo step for something the user never did, and sends an operation to the server.
- **Loading a document** with missing keys records a step and sends an operation for each such block.
- **The author's next edit.** A late `checked: false` from a peer could overwrite the tick the author has just made.

**Rule.** What is sent and recorded depends on what the node is, not on when it is created:

| Event | Sent and recorded |
|---|---|
| By another user, or without a `userId` (loading a document) | No |
| By the local user: a node from the data of a new block (D1) | No, `BlockAddedEvent` carries it |
| By the local user: a default key registered by a tool | No, every client registers it |
| By the local user: anything else | Yes |

Only the adapter knows that a key is a default, so it says so. `registerTextInputKey()` and `registerValueKey()` pass `isInitialization: true` to `api.blocks.createData()`. `createDataNode` passes it on, and `BlockNode` marks the event with `isInitialization`, which bubbles as D1 describes. The event keeps its `userId`. `CollaborationManager` and core's `UndoRedoManager` only check the marker, so neither they nor the model have to know why or when the key was created. The model knows nothing about collaboration: the flag says that every client creates the node on its own, and a plugin with another approach to synchronization can use it too.

The author's client doesn't send the key either. So registering a default never sends an operation, and can't overwrite anything. The first real change of the key is sent as usual, and creates the key everywhere.

**A default can't add array elements or text.** The server has no tools, so it would never get them, and later positions in that array or text would point to another place there. For example, typing at the end of a default `Untitled` would be rejected, because the server's text is empty. `createDataNode` with `isInitialization` throws when it would add an element: at a position, inside of a missing element, or with data that has a non-empty array or a non-empty text in it. An empty text, an empty array and an array stored as one value are allowed. Initial elements and text belong in the data of the block. If a block comes without the array, the tool creates the first element when the user starts to type.

**What tools have to do:**

- register only defaults, and set what the user enters with `updateValue()` or `createData()`. A value the user has entered which is passed to `registerValueKey()` stays on their client;
- pass `isInitialization` when they create a default with `createData()` directly;
- treat a missing key as its default, and register missing keys both when the block changes and when an element is added;
- not change data in response to a model event, except to register defaults. The client where the user acted makes the whole change, and the others only render it.

*Alternative considered: recognise default keys by the moment they are created.* The model would mark keys created while it dispatches the `BlockAddedEvent` of their block, and `CollaborationManager` would ignore keys the local user creates while it applies another user's change to the block. It needs no public option and covers tools that call `createData()` directly. Rejected after it had been implemented: it took two mechanisms in two packages, with exceptions for array elements, texts, replaced keys and shifted indexes, and it still missed keys created later, for example after a timeout. It also relied on events being dispatched synchronously, which #201 changes.

*Alternative considered: send default keys, and group operations which belong to one action.* Not enough: a default of a peer can still arrive after the author's edit, and the author's client doesn't know about defaults in an element another user inserts at the same time.

*Alternative considered: skip replaying a `DataNodeAdded` whose key already exists.* Not enough on its own: it removes only the replace on redo, and remote blocks and loading would still record steps, clear redo and send operations.

## Risks / Trade-offs

- **A saved document with a bracket in a data key no longer loads** (D5). `initializeDocument` throws and keeps the current document. Until now such a key was kept as a stray member next to the array it was meant for. No tool in this repository creates one.
- **A change a tool makes in its constructor is reported before the block itself.** `BlockRenderer` constructs tools in its `BlockAdded` listener, which runs before the ones of `CollaborationManager` and `UndoRedoManager`. A key the tool registers is marked (D9), so it is skipped. But if the tool *changes* data in its constructor, or creates a node which isn't marked as a default, the change is sent and recorded before the block: the server applies it to the block that is at that index or rejects it, and undo writes into the wrong block. No tool in this repository does this. The undo grouping change (#201, implemented in #221) queues model events, which fixes the order for every listener, so this change doesn't add a queue of its own. Tools must not change data in their constructor anyway: the tool of every client would do it.
- **Merging with #201.** `UndoRedoManager` in #221 skips value changes until `modifyData` supports data nodes. This change adds the support, so the exception has to be removed by whichever lands second. The marker doesn't depend on when an event is dispatched, so the event queue doesn't affect it.
- **`updateValue` and `insertText` past the end of an array leave holes** (known limitation, already on `main`). Their callers address an existing element. Only `createDataNode` and `insertData` add elements.
- **A write a user hasn't seen yet can come back with undo.** B's value reaches the server before A's change of the same value, while A's is on its way. A's change wins, and undoing it restores the value from before both, not B's, because `prevPayload` isn't updated. Documents converge.
- **Default keys can differ between clients and the server** (D9). The server may not have a default key until someone changes it. It gets defaults only with a whole document or block: from the first client, or when a block is moved or its removal is undone. Documents saved from an editor contain them too. Clients can differ as well: if A switches a list to checklist while B inserts an item, A has `checked: false` in the new item only if its tool also reacts to the inserted item. This is accepted, because the difference is only in keys that hold their default: the first real change of such a key is sent and creates it everywhere. So everything that reads the document, also outside of the editor, has to treat a missing key as its default. *Alternative*: send these keys. A late default from a peer could then overwrite the author's change, unless there was a new kind of operation that loses to any other write.
- **Undo leaves default keys** (D9). Undoing the switch to checklist restores `style`, but `checked: false` stays in the items of the clients, because it isn't recorded. It means the same as a missing key. If the tool removes the key itself, the removal is an ordinary change.
- **A wrong mark is silent** (D9). If a tool passes what the user has entered as a default, others don't get it, and if it creates a default without the mark, every client sends it. Nothing can detect this, so it is a rule for tools, stated in `docs/collaboration.md` and in the comments of the methods.
- **An array stored as one value is saved as an object** (known limitation, already on `main`). `ValueNode.serialized` copies the value into an object to add `$t`, so `['a', 'b']` becomes `{"0": "a", "1": "b", "$t": "v"}`. A `Modify` carries the array itself, so connected clients hold it correctly, but the saved document and a client that joins later get the object. So does a peer when a local `modifyData` replaces another node with an array, because that sends the serialized form. No tool in this repository stores an array this way; tools should create a data node per element. A fix changes the saved format, so it is left for a separate change.
- **Other changes a tool makes in response to a remote change are sent** (D9). To the model they look like the user's edits, and without an operation the documents would differ. Documents converge, but every client sends its own change and records an undo step, and a new array element is added once per client. So tools must not do it. The adapter's events don't tell whose change they report, so a tool can't tell either: it should make related changes where it handles the user's action, not in an `adapter:updated` listener.
- **Stale delete payloads.** A Delete carries a snapshot of the removed subtree. If a peer edits inside the element concurrently, the server still deletes the right element, but undoing the delete restores the snapshot without the peer's edit. For an object key this is so only if the peer's edit was concurrent: a later one is kept (D8).
- **Undo leaves objects and arrays which were created on the way to a key.** Creating `items.0.content` in an empty block also creates `items` and its first element, but only the key itself is reported and undone, so `{ items: [{}] }` is left. Clients agree on it. A tool should create the whole element (`items.0` with `{ content }`), then undo removes the element. Typing at a missing key leaves an empty text the same way.
- **Two users give a missing key different shapes.** If A types text at a missing `caption` while B creates `caption.url`, the second operation can't be applied. The server rejects it and closes its author's connection, as for any operation it can't apply (`fix-ot-client-convergence`), and `OTClient` doesn't handle that yet: the user can go on typing without being synchronized. The transformer doesn't know that typing creates the key. A key has one shape in every tool, so this isn't handled.
- **A replaced value discards concurrent edits at or inside it.** Under D6, a write at `meta` wins over a concurrent write at `meta.url` even if the server orders the `meta.url` write later. It also wins over a concurrent Delete of `meta`, and a write at `caption` discards text typed into `caption` at the same time. This matches how deleting a member discards concurrent edits inside it.
- **Dependency on `fix-ot-client-convergence`.** Until it lands, the server never transforms client operations and the client never rebases its pending ones, so concurrent array edits diverge exactly as concurrent text edits do today. The rules here are correct only on top of that fix. Undo of array edits also relies on its stack rebasing (D8).
- **The numeric-segment convention** rules out digit-only object keys for array semantics. It is cheap to state, and no current tool uses such keys.
- **Wire compatibility.** An older `ot-server` silently ignores `DataIndex` Insert/Delete (no model support) and drops `Modify`. Clients and server deploy together, which is already the rule for this monorepo.

## Migration Plan

No data migration. Ship `model-types`, `model`, `collaboration-manager`, `core` and `ot-server` together.

## Open Questions

None blocking. The array re-keying change must land before the List tool enables structural editing in collaboration mode.
