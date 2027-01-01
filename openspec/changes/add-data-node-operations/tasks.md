## 0. Prerequisite

- [x] 0.1 Build on top of the `fix-ot-client-convergence` implementation (explicit transform order, revision stamping, rebasing of pending operations, undo stacks rebased in each entry's own document, the spec that checks every pair)

## 1. Event attribution and initialization marker

- [x] 1.1 Write failing specs in `packages/model-types` for `DataNodeAddedEvent.detail.isInitialization`: it is `true` when passed and defaults to `false`
- [x] 1.2 Add the `isInitialization` detail field to `DataNodeAddedEvent`, as a fourth constructor parameter after `userId`; write failing specs for `BaseDocumentEvent.withIndex(index, userId)` (same class, action and data; `DataNodeAddedEvent` keeps the marker) and implement it with the `DataNodeAddedEvent` override
- [x] 1.3 Write failing `BlockNode` specs: `createDataNode` on a constructed block dispatches synchronously and unmarked; nodes created in `#initialize` dispatch after construction, marked
- [x] 1.4 Split `BlockNode.createDataNode` so that only `#initialize` keeps the microtask and sets the marker
- [x] 1.5 Write failing `EditorDocument` / `EditorJSModel` specs: a re-dispatched `DataNodeAddedEvent` keeps the marker at the `EditorDocument` and `EditorJSModel` levels, text, value and plugin-data events re-dispatched by `BlockNode` and `EditorDocument` keep their data and `userId`, and an explicit `createDataNode('user-1', …)` arrives with `userId: 'user-1'`
- [x] 1.6 Replace every re-dispatch of a child event with `event.withIndex(…)`: `BlockNode#listenAndBubbleTextNodeEvent`, `#listenAndBubbleValueNodeEvent`, `#listenAndBubblePluginDataEvent`, `EditorDocument#listenAndBubbleBlockEvent` (keeping the event's `userId`) and `EditorJSModel#listenAndBubbleDocumentEvents` (passing the context `userId`); leave the `CaretManagerCaretUpdatedEvent` re-dispatch as it is
- [x] 1.7 Write failing `BlockNode` / `EditorJSModel` specs for "Default keys are initialization": a node created with `isInitialization` is marked and keeps its `userId`, and one created without it isn't, also while its block is being added (design D9)
- [x] 1.8 Add `isInitialization` to `createDataNode` of `BlockNode`, `EditorDocument` and `EditorJSModel`, and mark the event with it
- [x] 1.9 Accept `isInitialization` in `BlocksAPI.createData`, and set it in `BlockToolAdapter` for registered keys, each with a failing spec first
- [x] 1.10 Write failing specs in `packages/model-types` for `createDataKey`: it throws on `items[0].content` and accepts `items.0.content`; implement the check, and correct the bracket key in the JSDoc example of `BlockToolAdapter#createDataNode` in `packages/sdk` (design D5)

## 2. Model replay by DataIndex

- [x] 2.1 Write failing `EditorDocument` specs for `modifyData` on a `DataIndex` (set value, emits `ValueModifiedEvent`; setting `undefined` on a node created by a first change keeps the node, and the serialized block omits the field; a key holding an object, an array or a `Text` is replaced, Removed then Added event, also with an object value, which becomes one value node; while `updateValue` still throws)
- [x] 2.2 Implement the `DataIndex` branch of `modifyData` via `updateValue`, replacing a node that isn't a value with a `ValueNode` constructed directly
- [x] 2.3 Write failing specs for `insertData` on a `DataIndex`: array splice, absent key, key holding `undefined` (filled, Added event only), existing object key replaced (Removed then Added event, no throw); `createDataNode` still throws for an existing key
- [x] 2.4 Implement replace-on-insert, with the new node in place before the events are dispatched (failing spec first: a tool that creates its missing key on `DataNodeRemovedEvent`), in the `DataIndex` branch of `insertData`, for a key that holds anything but `undefined` (depends on 2.6)
- [x] 2.5 Write failing `BlockNode` and `EditorJSModel` specs for `createDataNode` on a key holding `undefined`: it is filled and dispatches `DataNodeAddedEvent`, `undefined` over `undefined` does nothing, and any other existing key still throws; and `BlockToolAdapter` specs for registering a key after undoing its first change and registering a value key twice without initial data
- [x] 2.6 Make `BlockNode.createDataNode` treat an object key whose value node holds `undefined` as missing

## 3. Operations

- [x] 3.1 Write failing specs for `toModelData(operation)`: unwraps `[subtree]` for a `DataIndex` Insert/Delete, gives `undefined` for an empty array, passes other payloads through
- [x] 3.2 Implement and export `toModelData`; use it in `CollaborationManager.applyOperation`
- [x] 3.3 Write failing `CollaborationManager` specs: the three events map to Insert/Delete/Modify with the D3 shapes, with an empty payload for a node holding `undefined`, which reaches a peer as `undefined` and not `null`; marked initialization events, including default keys a tool registers in a new block or after a change by any user, produce no operation, no undo entry and no stack transform; a `Modify` with `payload` or `prevPayload` undefined survives a serialize/deserialize round trip as `undefined`
- [x] 3.4 Map the three events in `#handleEvent` and skip marked events before the local/remote branch
- [x] 3.5 Write `CollaborationManager` and convergence specs for default keys: neither the author nor a peer sends or records them, a change of one is sent, and other data a tool creates is sent (design D9)

## 4. Transformer

- [x] 4.1 Write failing `OperationsTransformer` specs for every row of the D5 table, for both data and text operations, including nested prefixes (`rows.2.cells.0`) and other blocks or arrays left unchanged; cover an array of primitives (a `Modify` at `items.1`) and an array of `Text` nodes (a text operation with `dataKey: 'items.1'`), each against an Insert and a Delete at `items.1`; an Insert and a Delete at `items.1` against a `Modify` at `items.1` are returned unchanged; a text operation and a `Modify` at or inside `items.2` against a Delete at `items.1` shift to `items.1` and don't become `Neutral`
- [x] 4.2 Write failing specs for the same-position Insert tie-break with the default order (shifts) and with `againstIsLater: true` (keeps position)
- [x] 4.3 Write failing specs for object-member Delete (`Neutral` at or under the key, formatting at the key included; an Insert or a data `Modify` at the key left unchanged) and for Insert vs. Insert on the same object key by transform order
- [x] 4.4 Write failing specs for overlapping writes (D6), transforming each pair in both directions: data and text operations under a written key become `Neutral` in both orders and the write is unchanged; a Delete, a text insert or delete, or formatting at exactly a written object key becomes `Neutral` and the write (Insert or Modify) is unchanged; at an array position (`items.1`), two Modify operations resolve by transform order, and a text operation becomes `Neutral` against a Modify, which is unchanged; a sibling key with a shared string prefix (`meta` / `metadata`) does not overlap
- [x] 4.5 Implement a key-relation helper (common prefix by segments, array position at that depth) and extend `#transformAgainstDataOperation` to handle Insert/Delete against operations and overlapping writes, re-keying `DataIndex` and `TextIndex` via a new data-key copy method
- [x] 4.6 Add cases to `packages/ot-server/src/convergence.spec.ts` (added by `fix-ot-client-convergence`): concurrent same-position inserts, an insert vs. a text edit in a later element, `meta` vs. `meta.url`, and an Insert vs. a Delete at `meta`, each in both server orders; and three clients whose tool registers `items.0.checked` when `style` changes: the author's next edit of it survives, and a client that loaded the document after an undone first change ends up the same
- [x] 4.7 Extend the spec that checks every pair (added by `fix-ot-client-convergence`) with data operations: Insert, Delete and Modify at array positions, in nested arrays, at object keys and under them, and text edits and formatting at and inside them, for both convergence and undo

## 5. Undo/redo

- [x] 5.1 Write failing collaboration `UndoRedoManager` / `CollaborationManager` specs: undo/redo of a data Insert, Delete (subtree with text restored) and Modify; undo stack re-keyed by a remote array insert
- [x] 5.2 Write failing core `UndoRedoManager` specs: value change undone without collaboration; block insert records `BlockAddedEvent` only; undo and redo of Enter at the end of a paragraph leave one `text` input and emit no `DataNodeRemovedEvent` for it; a tool creating a missing input for a remote block or a loaded document records no step and keeps the redo stack
- [x] 5.3 Pass block events to the model as a list in core `UndoRedoManager#apply` (D7), and skip marked initialization events in core `UndoRedoManager#handleEvent`
- [x] 5.4 Write failing collaboration `UndoRedoManager` specs for data operations (D8): two elements inserted at `items.0` and then a remote insert at `items.1` (the second undo removes the local element); two entries for one data value are both dropped when a collaborator overwrites it
- [x] 5.5 Write failing `CollaborationManager` specs for writes over an existing key (D4, D8): undoing a Delete of `meta` after a remote re-creation sends nothing and keeps the collaborator's `meta`; a remote replace rebases the stacks to the same result as a single Insert at `meta`; undoing a whole local replace of `meta` sends the Delete and then the Insert and restores the old subtree, redoing it restores the new one, and with a concurrent write to `meta` it converges to the same result as a single write

## 6. ot-server

- [x] 6.1 Write a failing `DocumentManager` spec: data Insert and Modify are applied and visible in `currentModelState()`
- [x] 6.2 Use `toModelData` in `DocumentManager#applyOperationToModel`

## 7. Docs and wrap-up

- [x] 7.1 Update `docs/collaboration.md` with the data operation kinds and the array transform rules
- [x] 7.2 Update `docs/events.md` for `isInitialization` (including default keys registered by tools) and synchronous dispatch
- [x] 7.3 Run `yarn build`, `yarn lint`, `yarn test`, and mutation tests for `collaboration-manager` and `model`
- [x] 7.4 Run `openspec validate add-data-node-operations --type change`

## 8. Fixes after the review of the implementation

Each with a spec that fails without the fix.

- [x] 8.1 Test Paragraph with the real Core: a new block has one input, also after undo and redo
- [x] 8.2 Reject array elements in defaults (D9)
- [x] 8.3 Drop undo entries which would write over a collaborator's later change inside of the key or bring back a key they deleted (D8), and test the resulting documents directly
- [x] 8.4 Create members of a key which holds `undefined`, and reject keys inside of values and texts (D4)
- [x] 8.5 Read and write own properties only in the keypath helpers (D5)
- [x] 8.6 Put an element inserted past the end of an array at its end, and report the actual position (D4)
- [x] 8.7 Do nothing when the same data is inserted again; report a node changed by a listener during a replace as it is, and skip initialization events of nodes which have been replaced (D4)
- [x] 8.8 Check data keys in `Index.parse`, and in the whole document before the current one is cleared (D5)
- [x] 8.9 Keep recording changes after a failed undo or redo
- [x] 8.10 Transform the stacks against a remote `Insert` with the same data, and keep what a collaborator has written inside of a key created with no data (D8)
- [x] 8.11 Send a node which replaces a removed one, both in a new block and after a remote change (D9)
- [x] 8.12 Reject text in defaults (D9)
- [x] 8.13 Run every spec of `collaboration-manager` in mutation tests
- [x] 8.14 Restore what an undone or redone step has actually removed, for data nodes and blocks (D8)
- [x] 8.15 Let an `Insert` without data lose to anything written at its key or inside of it (D6)
- [x] 8.16 Report a replaced node at its current key, and initial data as it is when its event is dispatched (D4)
- [x] 8.17 Reject keys in an array that aren't positions, and don't leave an empty text when inserting text fails (D4)
- [x] 8.18 Split `CollaborationManager`: batching and replaying of steps go to `UndoRedoManager`, and mapping of events to `toOperation`
- [x] 8.19 Mark default keys explicitly instead of recognising them by the moment they are created (D9)
- [x] 8.20 Rebase the undo and redo stacks against the received operation instead of the events it causes (D8)
- [x] 8.21 Rebase the undo and redo stacks when the document is changed by someone else without an operation: rendered again, cleared, or through the API (D8)
