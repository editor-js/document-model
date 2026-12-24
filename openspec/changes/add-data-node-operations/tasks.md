## 0. Prerequisite

- [ ] 0.1 Confirm `fix-ot-client-convergence` has landed (explicit transform order, revision stamping, rebasing of pending operations, undo stacks rebased in each entry's own document, the spec that checks every pair)

## 1. Event attribution and initialization marker

- [ ] 1.1 Write failing specs in `packages/model-types` for `DataNodeAddedEvent.detail.isInitialization`: it is `true` when passed and defaults to `false`
- [ ] 1.2 Add the `isInitialization` detail field to `DataNodeAddedEvent`, as a fourth constructor parameter after `userId`; write failing specs for `BaseDocumentEvent.withIndex(index, userId)` (same class, action and data; `DataNodeAddedEvent` keeps the marker) and implement it with the `DataNodeAddedEvent` override
- [ ] 1.3 Write failing `BlockNode` specs: `createDataNode` on a constructed block dispatches synchronously and unmarked; nodes created in `#initialize` dispatch after construction, marked
- [ ] 1.4 Split `BlockNode.createDataNode` so that only `#initialize` keeps the microtask and sets the marker
- [ ] 1.5 Write failing `EditorDocument` / `EditorJSModel` specs: a re-dispatched `DataNodeAddedEvent` keeps the marker at the `EditorDocument` and `EditorJSModel` levels, text, value and plugin-data events re-dispatched by `BlockNode` and `EditorDocument` keep their data and `userId`, and an explicit `createDataNode('user-1', …)` arrives with `userId: 'user-1'`
- [ ] 1.6 Replace every re-dispatch of a child event with `event.withIndex(…)`: `BlockNode#listenAndBubbleTextNodeEvent`, `#listenAndBubbleValueNodeEvent`, `#listenAndBubblePluginDataEvent`, `EditorDocument#listenAndBubbleBlockEvent` (keeping the event's `userId`) and `EditorJSModel#listenAndBubbleDocumentEvents` (passing the context `userId`); leave the `CaretManagerCaretUpdatedEvent` re-dispatch as it is
- [ ] 1.7 Remove the file-level `// Stryker disable all` and `/* istanbul ignore file */` from `packages/model/src/EditorJSModel.ts`, since D9 adds logic there; if the plain proxy methods need an exclusion, put it on those methods only. Then write failing `EditorJSModel` specs for "Inputs created while a block is added are initialization": a data node created by a listener during the `BlockAddedEvent` of its block is marked and keeps its `userId`; one created outside that dispatch, or in another block, is not; the block is matched after a listener shifts its index (design D9)
- [ ] 1.8 In `EditorJSModel`, keep the `BlockNode`s whose `BlockAddedEvent` is being dispatched, and mark a `DataNodeAddedEvent` whose block is one of them when it is re-created
- [ ] 1.9 Write failing `EditorJSModel` specs for "Keys created in reaction to a remote change are initialization": a key the local user creates while another user's event for the same block is dispatched is marked and keeps its `userId`; one created in reaction to a local change, in another block, at an array position, or in the next block while a remote `BlockRemovedEvent` is dispatched is not (design D9)
- [ ] 1.10 Keep the `BlockNode`s for which another user's event other than `BlockRemovedEvent` is being dispatched as well, and mark a local `DataNodeAddedEvent` for one of them unless its key is an array position
- [ ] 1.11 Write failing specs in `packages/model-types` for `createDataKey`: it throws on `items[0].content` and accepts `items.0.content`; implement the check, and correct the bracket key in the JSDoc example of `BlockToolAdapter#createDataNode` in `packages/sdk` (design D5)

## 2. Model replay by DataIndex

- [ ] 2.1 Write failing `EditorDocument` specs for `modifyData` on a `DataIndex` (set value, emits `ValueModifiedEvent`; setting `undefined` on a node created by a first change keeps the node, and the serialized block omits the field; a key holding an object, an array or a `Text` is replaced, Removed then Added event, also with an object value, which becomes one value node; while `updateValue` still throws)
- [ ] 2.2 Implement the `DataIndex` branch of `modifyData` via `updateValue`, replacing a node that isn't a value with a `ValueNode` constructed directly
- [ ] 2.3 Write failing specs for `insertData` on a `DataIndex`: array splice, absent key, key holding `undefined` (filled, Added event only), existing object key replaced (Removed then Added event, no throw); `createDataNode` still throws for an existing key
- [ ] 2.4 Implement replace-on-insert in the `DataIndex` branch of `insertData`, for a key that holds anything but `undefined` (depends on 2.6)
- [ ] 2.5 Write failing `BlockNode` and `EditorJSModel` specs for `createDataNode` on a key holding `undefined`: it is filled and dispatches `DataNodeAddedEvent`, `undefined` over `undefined` does nothing, and any other existing key still throws; and `BlockToolAdapter` specs for registering a key after undoing its first change and registering a value key twice without initial data
- [ ] 2.6 Make `BlockNode.createDataNode` treat an object key whose value node holds `undefined` as missing

## 3. Operations

- [ ] 3.1 Write failing specs for `toModelData(operation)`: unwraps `[subtree]` for a `DataIndex` Insert/Delete, gives `undefined` for an empty array, passes other payloads through
- [ ] 3.2 Implement and export `toModelData`; use it in `CollaborationManager.applyOperation`
- [ ] 3.3 Write failing `CollaborationManager` specs: the three events map to Insert/Delete/Modify with the D3 shapes, with an empty payload for a node holding `undefined`, which reaches a peer as `undefined` and not `null`; marked initialization events, including an input a tool creates for a new block and a key it creates in reaction to a remote change, produce no operation, no undo entry and no stack transform; a `Modify` with `payload` or `prevPayload` undefined survives a serialize/deserialize round trip as `undefined`
- [ ] 3.4 Map the three events in `#handleEvent` and skip marked events before the local/remote branch

## 4. Transformer

- [ ] 4.1 Write failing `OperationsTransformer` specs for every row of the D5 table, for both data and text operations, including nested prefixes (`rows.2.cells.0`) and other blocks or arrays left unchanged; cover an array of primitives (a `Modify` at `items.1`) and an array of `Text` nodes (a text operation with `dataKey: 'items.1'`), each against an Insert and a Delete at `items.1`; an Insert and a Delete at `items.1` against a `Modify` at `items.1` are returned unchanged; a text operation and a `Modify` at or inside `items.2` against a Delete at `items.1` shift to `items.1` and don't become `Neutral`
- [ ] 4.2 Write failing specs for the same-position Insert tie-break with the default order (shifts) and with `againstIsLater: true` (keeps position)
- [ ] 4.3 Write failing specs for object-member Delete (`Neutral` at or under the key, formatting at the key included; an Insert or a data `Modify` at the key left unchanged) and for Insert vs. Insert on the same object key by transform order
- [ ] 4.4 Write failing specs for overlapping writes (D6), transforming each pair in both directions: data and text operations under a written key become `Neutral` in both orders and the write is unchanged; a Delete, a text insert or delete, or formatting at exactly a written object key becomes `Neutral` and the write (Insert or Modify) is unchanged; at an array position (`items.1`), two Modify operations resolve by transform order, and a text operation becomes `Neutral` against a Modify, which is unchanged; a sibling key with a shared string prefix (`meta` / `metadata`) does not overlap
- [ ] 4.5 Implement a key-relation helper (common prefix by segments, array position at that depth) and extend `#transformAgainstDataOperation` to handle Insert/Delete against operations and overlapping writes, re-keying `DataIndex` and `TextIndex` via a new data-key copy method
- [ ] 4.6 Add cases to `packages/ot-server/src/convergence.spec.ts` (added by `fix-ot-client-convergence`): concurrent same-position inserts, an insert vs. a text edit in a later element, `meta` vs. `meta.url`, and an Insert vs. a Delete at `meta`, each in both server orders; and three clients whose tool registers `items.0.checked` when `style` changes: the author's next edit of it survives, and a client that loaded the document after an undone first change ends up the same
- [ ] 4.7 Extend the spec that checks every pair (added by `fix-ot-client-convergence`) with data operations: Insert, Delete and Modify at array positions, in nested arrays, at object keys and under them, and text edits and formatting at and inside them, for both convergence and undo

## 5. Undo/redo

- [ ] 5.1 Write failing collaboration `UndoRedoManager` / `CollaborationManager` specs: undo/redo of a data Insert, Delete (subtree with text restored) and Modify; undo stack re-keyed by a remote array insert
- [ ] 5.2 Write failing core `UndoRedoManager` specs: value change undone without collaboration; block insert records `BlockAddedEvent` only; undo and redo of Enter at the end of a paragraph leave one `text` input and emit no `DataNodeRemovedEvent` for it; a tool creating a missing input for a remote block or a loaded document records no step and keeps the redo stack; the same for a key it creates in reaction to a remote change
- [ ] 5.3 Skip marked initialization events in core `UndoRedoManager#handleEvent`
- [ ] 5.4 Write failing collaboration `UndoRedoManager` specs for data operations (D8): two elements inserted at `items.0` and then a remote insert at `items.1` (the second undo removes the local element); two entries for one data value are both dropped when a collaborator overwrites it
- [ ] 5.5 Write failing `CollaborationManager` specs for writes over an existing key (D4, D8): undoing a Delete of `meta` after a remote re-creation sends nothing and keeps the collaborator's `meta`; a remote replace rebases the stacks to the same result as a single Insert at `meta`; undoing a whole local replace of `meta` sends the Delete and then the Insert and restores the old subtree, redoing it restores the new one, and with a concurrent write to `meta` it converges to the same result as a single write

## 6. ot-server

- [ ] 6.1 Write a failing `DocumentManager` spec: data Insert and Modify are applied and visible in `currentModelState()`
- [ ] 6.2 Use `toModelData` in `DocumentManager#applyOperationToModel`

## 7. Docs and wrap-up

- [ ] 7.1 Update `docs/collaboration.md` with the data operation kinds and the array transform rules
- [ ] 7.2 Update `docs/events.md` for `isInitialization` (including keys created while a block is added or in reaction to a remote change) and synchronous dispatch
- [ ] 7.3 Run `yarn build`, `yarn lint`, `yarn test`, and mutation tests for `collaboration-manager` and `model`
- [ ] 7.4 Run `openspec validate add-data-node-operations --type change`
