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

`DataNodeAddedEvent` therefore gets a boolean marker, `detail.isInitialization`. `BlockNode` sets it for events dispatched from `#initialize`, and `EditorJSModel` sets it for inputs a tool creates while its block is added (D9). `CollaborationManager` and core's `UndoRedoManager` skip marked events entirely: no operation, no undo entry and no transform of the undo stacks. `BlockToolAdapter` does not look at the marker.

The marker would be lost when the event bubbles. Every layer of the model re-creates a child's event with a wider index, and each does it differently:

- `BlockNode#listenAndBubbleTextNodeEvent` calls `new ctor(index, event.detail.data)`, without a `userId`.
- `BlockNode#listenAndBubbleValueNodeEvent` and `#listenAndBubblePluginDataEvent` construct a `ValueModifiedEvent` / `PluginDataModifiedEvent` by name, with the `userId` read from `getContext()`.
- `EditorDocument#listenAndBubbleBlockEvent` calls `new ctor(completeIndex, event.detail.data)`, without a `userId`.
- `EditorJSModel#listenAndBubbleDocumentEvents` calls `new ctor(index, event.detail.data, userId)`, with the `userId` read from `getContext()`.

Passing a fourth argument through a generic constructor call would pass it to every event class.

`DataNodeAddedEvent` takes the marker as a fourth constructor parameter, after `userId`: `(index, data, userId, isInitialization = false)`. Other event classes are unchanged. `BaseDocumentEvent` gains `withIndex(index, userId = this.detail.userId)`, which returns an event of the same class with the new index and `userId` and the same action and data. By default it calls `new ctor(index, data, userId)`. A class with extra detail fields overrides it, and `DataNodeAddedEvent` does so to keep `isInitialization`.

`withIndex` becomes the only way the model re-dispatches a child's event: all five sites above call `event.withIndex(…)`. The `BlockNode` and `EditorDocument` sites keep the event's own `userId` (the default), and `EditorJSModel` passes the context `userId`, as now. This also stops `BlockNode` and `EditorDocument` from dropping `userId` on the way up. The next event class with an extra field only overrides `withIndex`, instead of adding an `instanceof` check at each site.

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

`subtree` is the event's `BlockNodeDataSerializedValue`. Wrapping it in a one-element array keeps `InsertOrDeleteOperationData.payload` `ArrayLike`, matching block operations (`[BlockNodeSerialized]`). It also means the text transformer's `payload.length` reads never see an arbitrary object. `ModifyOperationData.payload` / `prevPayload` already accept any JSON value (`depth: 2`, `checked: false`).

The model's `insertData` / `removeData` take the raw subtree for a `DataIndex`. A single exported helper, `toModelData(operation)`, unwraps `[subtree]` for a `DataIndex` Insert/Delete and returns `payload` unchanged otherwise. `CollaborationManager.applyOperation` and `ot-server`'s `DocumentManager#applyOperationToModel` both call it, so there is one source of truth for the shape.

`BatchedOperation.canAdd` already returns `false` for non-text indexes, so each data operation is its own undo step.

### D4. Model replay semantics for `DataIndex`

- `modifyData(DataIndex, { value })` calls `updateValue(blockIndex, dataKey, value)`. It creates the node if it is absent, as `updateValue` already does.
- **A value that didn't exist.** `updateValue` on a missing key creates a `ValueNode` holding `undefined` and emits only `ValueModified`, so the first change of an optional field (List's `checked?`) has `previous: undefined`. Undoing it sets the value back to `undefined` and keeps the node; it does not remove the node. A `ValueNode` holding `undefined` is dropped when the document is serialized to JSON, so the saved data matches the data before the change. On the wire, `JSON.stringify` drops an `undefined` `payload` or `prevPayload`, and the receiver reads it back as `undefined`, which is the same value. Removing the node instead would turn the undo of a `Modify` into a `DataNodeRemoved`, a different operation type with its own transform rules.
- **Existence is not the same as holding a value.** The empty node stays in the model, so `createDataNode` on that key throws `AlreadyExistingKeyError`. `BlockToolAdapter` would run into that: it decides whether to create a key by checking `getData(…) !== undefined`, and a node holding `undefined` looks absent. A List tool that registers `items.N.checked` when switching to the checklist style would throw after such an undo. It happens on `main` without undo as well: registering a value key twice without initial data throws, and `removeKey` silently skips such a key. `BlocksAPI` therefore gains `hasData({ block, key })`, backed by `hasDataNode` on `EditorJSModel`, `EditorDocument` and `BlockNode`, which returns whether the key exists whatever it holds. `BlockToolAdapter` uses it when it registers and when it removes a key.
- `insertData(DataIndex, subtree)`:
  - when the parent is an array, it splices, as `createDataNode` does now;
  - when the key does not exist, it creates the node;
  - when the key already exists outside an array, it removes the existing node and then creates the new one. This emits `DataNodeRemoved` and then `DataNodeAdded`.
  
  The direct `createDataNode` API keeps throwing `AlreadyExistingKeyError`. Only the replay path replaces.

  A replace happens only when a remote Insert is applied over a key that exists, on the server or on a client: for example, two users create `K` at the same time and the later Insert replaces the earlier one. Undo and redo don't cause one, because an entry whose key a collaborator has written since is dropped (D8).

  A replace is two events, not one, so it rebases the undo stacks twice, first against the Delete and then against the Insert. This is intended: under D5 and D6, transforming against "Delete `K`, then write `K`" gives the same result as against "write `K`" alone. Operations under `K` become `Neutral` either way, a write at `K` survives the Delete and then goes through last-writer-wins, and a Delete at `K` becomes `Neutral` either way. The cost is a `KeyRemoved` / `KeyAdded` pair for adapters, which recreates the input. A dedicated replace event isn't worth a new event type across `model-types`, `sdk` and `core`.
- `removeData(DataIndex)` is unchanged (`removeDataNode`).

Replacing on insert is what lets two concurrent creations of the same object key converge (D6). Without it, `ot-server` throws on the second one.

### D5. Array positions in the transformer

The transformer has no model, so it reads array positions from the key: **a path segment that is a non-negative integer addresses an array element.** This matches `keypath.insert` / `remove` and `renumberKeys`, which already treat numeric segments as array indices. Object keys made only of digits are not supported for array semantics. A tool must not use them, and the spec says so.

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

**Tie-break for two Inserts at the same array position.** This uses the explicit order argument from `fix-ot-client-convergence`, `op.transform(against, againstIsLater)`. `op` shifts to `i+1` iff `against` comes earlier (`againstIsLater` is false). Revisions are not consulted: remote operations reach the undo stacks rebuilt from model events, without one. All three paths give the same order:

- *Server.* Incoming `A` is reduced through history op `B` (default order), so `A` shifts. `B` stays at `i` and `A` goes to `i+1`.
- *Author of `A`.* `OTClient` transforms incoming `B` against its unacknowledged `A` with `againstIsLater: true`, so `B` stays at `i`. The local `A` moves to `i+1` because the model splices, and the client rebases `A` against `B` with the default order. The result is the same order.
- *Undo stacks.* The remote operation counts as later than every entry (D8). Undoing a local insert is a Delete, which shifts past a remote insert at the same position. Undoing a local delete is an Insert, which keeps its position, so the restored element lands in front of the remote one.

### D6. Conflicting writes on the same or overlapping keys

A *write* here is a `Modify`, or an `Insert` at a key whose last segment is not an integer, which replaces whatever is at that key (D4). An Insert at an array position doesn't replace anything and follows D5. Two keys *overlap* when one equals the other or is a prefix of it by whole segments (`meta` and `meta.url`, but not `meta` and `metadata`). D5 shifting is applied first, and overlap is checked on the shifted keys.

Overlapping operations are resolved by depth, and every rule gives the same result whichever operation is transformed against the other:

- **The shallower key wins.** A write or a Delete at a key replaces or removes the whole subtree, so it wins over any operation under that key, regardless of order. An `op` under the key (`Insert`, `Delete`, `Modify` or a text operation) becomes `Neutral` when transformed against it. The operation at the shallower key, transformed against one under its key, is returned unchanged. The Delete half is D5's object-member rule; the write half is new.
- **At the same key, a write wins over anything that isn't a write.** A Delete or a text operation at exactly the key of a write becomes `Neutral` when transformed against the write, in either order, and the write transformed against it is returned unchanged. For a Delete, this is the other direction of D5's exception, where a write at the deleted key is kept. Without it, the deleting client keeps the node the server removed, or the writing client loses the node the server kept.
- **Two writes at the same key.** Last-writer-wins in server order: `op` becomes `Neutral` iff `against` comes later (`againstIsLater`). Otherwise `op` is kept and applied after `against`. This is the rule `fix-ot-client-convergence` sets for values. With replace-on-insert (D4), it also covers two Inserts creating the same object key.
- **Two Deletes at the same key.** The one transformed becomes `Neutral`, as in D5.
- **Array positions.** When the key's last segment is an integer, the same-key rules above don't apply and D5 decides: a Delete at `P.i` wins over a `Modify` at exactly `P.i` in both directions, and an array Insert shifts the operations at and after its position.

For example, X inserts `meta = {url: 'a'}` while Y deletes `meta`. In either server order, everyone ends with `{url: 'a'}`.

- *Server takes X first.* Y is transformed against X and becomes `Neutral`; client X ignores the broadcast. Client Y transforms incoming X against its unacknowledged Y, and X stays unchanged, re-creating `meta`.
- *Server takes Y first.* X is transformed against Y and stays unchanged. Client Y applies X after its acknowledgement. Client X transforms incoming Y against its unacknowledged X, and Y becomes `Neutral`.

The same walk-through holds for X inserting `meta` while Y inserts `meta.url = 'b'`, with Y's write under the key instead of a Delete at it.

*Alternative*: last-writer-wins across levels, where an earlier ancestor write is kept and a later descendant write is applied inside it. That gives the descendant write a chance to win, but the client that sent the descendant write must then patch the incoming ancestor payload with its own write. For a text operation under the key, that means applying a text operation to a serialized subtree, which the transformer can't do without a model. The rules above need no payload rewriting and match how D5 treats deleted members.

Every new rule is added to the existing `#transformAgainstDataOperation` branch, which `#applyTransformation` already dispatches to for any `DataIndex` `againstOp`. Text operations stop being returned unchanged there. Data operations transformed against *text* operations, and anything transformed against *block* operations, keep their current rules: `DataIndex` already has `withBlockIndex`.

### D7. Undo/redo

`Operation.inverse()` already swaps Insert ↔ Delete with the same payload and swaps `payload` / `prevPayload` for Modify. With D3 and D4 in place, collaboration undo of a data operation works without new code. Core's `UndoRedoManager` replays `event.data` for Added/Removed (the raw subtree, which matches the model) and inverts Modified, so it works once D1 (skip the marker), D2 (attribution) and D4 (`modifyData`) are in place, for nodes that haven't moved. It is single-user and key-based by design: it ignores remote events and doesn't rebase anything, which is correct for local LIFO undo only as long as each recorded event carries the node's current key. After an array splice, nodes keep reporting the key they were created with, so core undo of edits inside shifted array items depends on the re-keying change.

Collaboration undo also depends on the stacks being rebased correctly against remote operations, which D8 fixes.

### D8. Undo stacks are rebased in each entry's own document

`UndoRedoManager.transformStack` transforms every stack entry against the same remote operation. The remote operation is expressed in the current document, but only the newest entry was recorded there. Each older entry was recorded before the entries above it were applied, so the remote operation's position is wrong for it. With two local inserts at `items.0` and then a remote insert at `items.1`, both entries stay at `items.0`, and the second undo deletes the remote element instead of the first local one.

This already happens with text, independently of this change. Type `a` into an empty paragraph, then type `b` at 0 as a separate undo step (`ba`). A remote user inserts `R` at 1 (`bRa`). The first undo deletes `b`. The second undo deletes position 0, which is now `R`, and leaves `a`. This change makes the same flaw reachable through array edits, so it fixes it here.

`transformStacks` rebases each stack from the newest entry to the oldest, carrying the remote operation `r` back through the history:

1. Take the entry's inverse `u`. It applies to the same document as `r`. For a text Insert, `u` is a Delete over the whole inserted range, which `fix-ot-client-convergence` provides. On `main` it keeps the Insert's empty range and doesn't shift correctly.
2. Transform `u` against `r` with `againstIsLater: true`, and store the inverse of the result as the new entry. An entry that becomes `Neutral` is dropped, as now.
3. Transform `r` against `u` as it was before step 2, with the default order. That expresses `r` in the document as it was before the entry, for the next older one. The flags in steps 2 and 3 are opposite, so a position tie resolves the same way in both.
4. If `r` becomes `Neutral`, it was entirely inside what the entry added. The older entries don't depend on it and are left unchanged.

A batch entry is rebased the same way, operation by operation, through its inverse operations in the order they apply. Today's batches (contiguous typing or deleting) give the same result as before, but the fold keeps them correct for any sequence. The redo stack is rebased with the same procedure, starting from the original `r`, because its newest entry was also recorded in the current document.

**Undo never overwrites a collaborator's newer value.** `fix-ot-client-convergence` sets this for the stacks, and the order in steps 2 and 3 keeps it. The local user sets `checked` to `true`, a collaborator sets it to `false`, and the local entry becomes `Neutral` and is dropped. `r` wins against `u` in step 3, so it is carried back unchanged and also drops older entries for the same value. The rule holds for plugin data, for data values and for object keys: undoing a Delete of `meta` after a collaborator re-created it leaves the collaborator's `meta`.

*Alternative*: a separate bug change on `main`. The fix needs the transform order argument from `fix-ot-client-convergence` for step 3, and this change is where it becomes reachable for structural edits, so it lives here.

### D9. Inputs that tools create while their block is added are initialization too

D1 marks the `DataNodeAddedEvent`s of `BlockNode#initialize`. That doesn't cover the inputs a block tool creates for itself. `BlockRenderer` constructs the tool synchronously in its `BlockAdded` listener, and tools such as Paragraph and Header call `adapter.registerTextInputKey()` / `registerValueKey()` in their constructor. When the key is missing, the adapter creates it with `api.blocks.createData()`. The block is constructed by then, so under D2 the event is synchronous, attributed to the local user and unmarked. A key is missing whenever a block is added with partial data: Enter at the start or end of a block inserts `data: {}`, and a loaded or remote document may lack keys.

Recorded and sent as a local change, such an input breaks three things:

- **Undo and redo of Enter.** Enter at the end of a paragraph records `BlockAdded`, then the tool's `DataNodeAdded` for `text` as a step of its own. The first undo removes the new block's input and leaves an empty block without it. Redo adds the block, the tool creates `text` again, and replaying the recorded `DataNodeAdded` goes through `insertData`, which D4 makes replace the existing key: the adapter re-creates the DOM input, and collaboration sends a `Delete` and an `Insert` for it.
- **Remote blocks.** A remote block without the key makes the local tool create it as the local user. That clears the redo stack, records an undo step that would remove an input from another user's block, and sends an operation to the server.
- **Loading a document** with missing keys records a step and sends an operation for each such block.

**Rule.** A `DataNodeAddedEvent` for block *X* that is produced while `EditorJSModel` dispatches the `BlockAddedEvent` of *X* is marked `isInitialization`, like the events of `BlockNode#initialize`. It keeps its `userId`. `EditorJSModel` decides this when it re-creates the event (D1), because only it knows which `BlockAddedEvent` it is dispatching: it keeps the `BlockNode`s whose `BlockAddedEvent` is being dispatched, and resolves the event's `blockIndex` to its `BlockNode` at that moment. *X* is matched by its `BlockNode`, not by the index, because a listener may insert a block before *X* during that dispatch and shift its index. Listeners on a `BlockNode` or `EditorDocument` don't see the marker, and none of them needs it. This needs no API and covers every path: user actions, undo and redo replay, remote blocks, loading, and tools that call `api.blocks.createData()` directly in their constructor. A `createDataNode` at any other time, including on block *X* outside its `BlockAdded` dispatch, is still unmarked, as D2 says.

Inputs that tools create this way aren't sent to the OT server; every client's tool creates the same key with the same default. That is what happens on `main` today, where these events lose their `userId`, and this rule makes it explicit.

*Alternative considered: an explicit flag from the adapter (`registerTextInputKey`/`registerValueKey` pass `isInitialization` through `api.blocks.createData()`).* Rejected: it adds an option to the public `BlocksAPI`, and it misses tools that call `createData` directly.

*Alternative considered: skip replaying a `DataNodeAdded` whose key already exists.* Not enough on its own: it removes only the replace on redo, and remote blocks and loading would still record steps, clear redo and send operations.

## Risks / Trade-offs

- **A plugin that adds an input to a new block from its own `BlockAdded` listener has it treated as initialization** (D9): it isn't recorded or sent. Such a plugin runs on every client too, so each client creates the input itself, like a tool would.
- **Stale delete payloads.** A Delete carries a snapshot of the removed subtree. If a peer edits inside the element concurrently, the server still deletes the right element, but undoing the delete restores the snapshot without the peer's edit. Block deletes behave the same way today. This is accepted and documented.
- **A replaced value discards concurrent edits at or inside it.** Under D6, a write at `meta` wins over a concurrent write at `meta.url` even if the server orders the `meta.url` write later. It also wins over a concurrent Delete of `meta`, and a write at `caption` discards text typed into `caption` at the same time. This matches how deleting a member discards concurrent edits inside it.
- **Dependency on `fix-ot-client-convergence`.** Until it lands, the server never transforms client operations and the client never rebases its pending ones, so concurrent array edits diverge exactly as concurrent text edits do today. The rules here are correct only on top of that fix. D8 also needs two of its text fixes: `Operation.inverse()` of an Insert covers the inserted range, and a Delete covers text inserted inside it. Without them, the second undo in D8's `bRa` example removes `R`.
- **The numeric-segment convention** rules out digit-only object keys for array semantics. It is cheap to state, and no current tool uses such keys.
- **Wire compatibility.** An older `ot-server` silently ignores `DataIndex` Insert/Delete (no model support) and drops `Modify`. Clients and server deploy together, which is already the rule for this monorepo.

## Migration Plan

No data migration. Ship `model-types`, `model`, `collaboration-manager`, `core` and `ot-server` together.

## Open Questions

None blocking. The array re-keying change must land before the List tool enables structural editing in collaboration mode.
