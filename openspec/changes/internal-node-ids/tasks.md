## 0. Preconditions

- [ ] 0.1 Check that `add-data-node-operations` (#211) is implemented on `main`: data node inserts, removes and value changes are operations and undoable, and `createDataNode` on a built block dispatches synchronously (D2), which keys computed at dispatch rely on. Events queued while a block is built carry the current data and are skipped for removed or replaced nodes. Stop if it isn't
- [ ] 0.2 Check that `add-tool-input-events` (#209) is implemented on `main` and its requirement for forwarding `keydown` is in `openspec/specs/dom-adapters/spec.md`. Stop if it isn't
- [ ] 0.3 Add a MODIFIED delta for that requirement: each `key` is the current data key of the input's node when the event is dispatched, not the key the input is registered under

## 1. Model: node identity

- [ ] 1.1 Write failing `BlockNode` integration tests: text and value events of a node should carry its current key after inserts and removes before it in an array, including nested arrays; a removed node, or one replaced at an object key, should dispatch no events
- [ ] 1.2 Add parent links to `BlockNode` (a `WeakMap` from each container and node to its parent, with the key for object children only) and compute a node's key from them when its events are dispatched, instead of capturing it at creation. A node has no key when, at any level, its parent no longer holds the child. Use the same lookup where #211 searches the data for a node's key. Link containers that keypath `set` creates implicitly too, and test that a node created at `items.0.content` in a block without `items` dispatches events with that key
- [ ] 1.3 Add `NodeId` to `model-types` as `Nominal<string, 'NodeId'>`, like `DataKey`
- [ ] 1.4 Write failing `BlockNode` tests:
  - should assign a unique id to every text and value node, including nodes created with `createDataNode`, `insertText` and `updateValue` on missing keys
  - should not include ids in `serialized` or in events
  - should resolve a key to the id of the node at it, and return undefined when there is no node
  - should resolve an id to the node's current key after inserts and removes before it, including in nested arrays
  - should return undefined for the id of a removed node, of a node nested in a removed item, and of a node replaced at an object key
- [ ] 1.5 Generate ids per model instance (a counter) and keep `id ↔ node` maps in `BlockNode`. Delete the ids of a whole subtree from them whenever it leaves the data, before any event of the change: in `removeDataNode`, when a node is replaced, and when `createDataNode`, `insertText` or `updateValue` fill a key holding `undefined` or create something inside one. Do it where nodes are taken out of the data, not per public method, and test each of these paths
- [ ] 1.6 Add per-block `id → key` and `key → id` caches, cleared before the event of every data node insert or remove, and when `insertText` or `updateValue` creates a node. Write tests that a cached key is not returned after a shift, and that a key cached as missing resolves once `insertText` creates its node
- [ ] 1.7 Expose `resolveId(blockId, key)` and `resolveKey(blockId, id)` on `EditorDocument` and `EditorJSModel`. Write a failing test first that both return undefined for an unknown or removed block
- [ ] 1.8 Write a `collaboration-manager` test: after an item is inserted above item B, typing into B should produce an operation with B's current key
- [ ] 1.9 Write a core `UndoRedoManager` test: after an item is inserted above item B, typing into B and undoing should remove the text from B and leave the other items unchanged

## 2. SDK and core: node-identity service

- [ ] 2.1 Re-export `NodeId` from `@editorjs/sdk`, and add `NodeIdentityAPI` there, and `EditorjsAdapterPluginParams` extending `EditorjsPluginParams` with a `nodeIdentity` field; type `EditorjsAdapterPluginConstructor` with it
- [ ] 2.2 Write a failing core test that the adapter plugin receives the service and block tools don't
- [ ] 2.3 Pass `nodeIdentity` from core's `#initializeAdapter`, backed by `EditorJSModel.resolveId`/`resolveKey`, and hand it to `CaretAdapter` and `DOMBlockToolAdapter` in the DOM adapter plugin; `DOMBlockToolAdapter` passes it to the SDK's base `BlockToolAdapter`
- [ ] 2.4 Document in the adapter contract that model events must be handled synchronously, that a listener must not insert or remove array items or blocks while handling one, that `handleModelUpdate` runs before the tool is notified, and that the key in `KeyAdded`, `KeyRemoved` and `ValueNodeChanged` is valid only while the event is handled, so tools must not store it; and that an input of a removed node may be detached only inside the `KeyRemoved` handler
- [ ] 2.5 Write a failing test in `BlockToolAdapter.spec.ts` that `handleModelUpdate` runs before `KeyAdded`, `KeyRemoved` and `ValueNodeChanged` are dispatched, then swap the order in the SDK base adapter. Add a protected check for whether a key is at or under a key being removed, backed by a stack, and test it with a removal nested in a `KeyRemoved` handler
- [ ] 2.6 Write failing tests in `BlockToolAdapter.spec.ts` for the function `registerValueKey` returns: after an insert above, it should update the value at the node's new key; after the node is removed or replaced, or its block removed, it should change and create nothing, and calling `registerValueKey` again should return one for the new node. Then make it remember the node id and call `resolveKey` on each call

## 3. DOM adapters: id-keyed registry

- [ ] 3.1 Write failing `InputsRegistry` tests: should register, look up and unregister by `(blockId, nodeId)`; should look up an element's id; registering an element for another node, in the same or another block, should clear its previous binding; registering another element for a node should unregister the previous one
- [ ] 3.2 Rewrite `InputsRegistry` as `Map<BlockId, Map<NodeId, HTMLElement>>` and a `WeakMap` from element to block id and node id that mirrors it. `NodeId` is assignable to `string`, so the compiler doesn't flag code that still treats it as a key: go through every reader of `register`, `unregister`, `getInput`, `getBlockInputs` and `entries`
- [ ] 3.3 `DOMBlockToolAdapter.setInput`: write a failing test that a missing key throws, registers nothing and creates no node, then resolve the key to an id and register
- [ ] 3.4 Write failing `DOMBlockToolAdapter` tests: a text event should be rendered in the input of the node at the event's key after a shift; removing an item should unregister only its inputs, not the input of the item that now has its key
- [ ] 3.5 Route model text events to the element by resolving the event's key to an id. On `DataNodeRemoved`, unregister the block's ids that no longer resolve to a key.
- [ ] 3.6 Write failing tests for `setInput(key, undefined)`: removing `items.1` while the tool detaches `items.1.content` in its `KeyRemoved` handler should keep the input of the item now at `items.1` bound; detaching an existing node's input should unregister it; detaching a key with no node should do nothing. Then make detach a no-op for keys at or under the key being removed, using the check from 2.5, and resolve the key otherwise
- [ ] 3.7 `beforeinput`: write a failing test that deleting a selection across two shifted items changes only those two, and failing tests that Backspace at the start of a block still merges it, and that Backspace at the start of a shifted item moves the caret to the item before it. Then resolve ids to keys when the event is handled, both for the range and where the adapter finds the input holding a collapsed caret, and skip inputs without a key. Don't change which inputs an event affects or which adapter acts on it
- [ ] 3.8 Remove the public `getAttachedInputs()` and `getInput(key)` from `DOMBlockToolAdapter`; the adapter keeps using the registry through its private `#attachedInputs` getter
- [ ] 3.9 `CaretAdapter`: translate through ids for selection → index (the `Range` → `Index` logic #208 extracts, which `editorjs:keydown` also uses) and index → selection, and in `findInput(blockIndex, key)`, which `FormattingAdapter` also uses
- [ ] 3.10 Write a `FormattingAdapter` test: formatting text in an item after an item is inserted above it should render the format in that item's input
- [ ] 3.11 Write a test for `editorjs:keydown`: after an item is inserted or removed above the caret's item, `detail.key` and every `inputs[].key` should be the items' current keys

## 4. Model: carets anchored by id

- [ ] 4.1 Write failing caret tests:
  - the caret should keep its item after an insert or removal above it, for the current user's and for remote carets
  - it should move with remote text inserted before it in a shifted item
  - another user's caret should move with text the current user inserts or removes before it, and with that user's own edits; the current user's caret should not be adjusted on their own edits
  - each end of a range should move on its own: an insert before, at and inside a range, a removal before, across and inside it, and a removal across a collapsed caret
  - updating a caret with a key or block that doesn't exist should drop that segment and not throw
  - the caret update event should come after the event of the change, with the caret already updated when that one is dispatched
  - its index should become null when its node or its block is removed
  - a selection across items should follow them after an insert above, and drop the segment of a removed item
  - it should follow its block when a block is inserted or removed above it, including an insert directly above, at the caret's own block index, which today leaves the caret in the new block
  - a caret update event should be dispatched for every caret, the current user's and others', when its computed index changes, after a data node or a block insert or remove
- [ ] 4.2 Store an internal anchor in `Caret` for indexes with a block, as a list of segments (`blockId`, plus `nodeId` and `textRange` for text segments) built from single and composite indexes, compute `index` and `toJSON()` from it through a resolver `CaretManager` gets from `EditorJSModel`, and translate in `update(index)`
- [ ] 4.3 In `EditorJSModel`, match text events to carets by resolving the event's key to an id, adjust every caret except the current user's on their own edits (`CaretManager` exposes its carets for this), move each end of a range independently, remove the block-index shift on `BlockAdded`/`BlockRemoved`, and dispatch caret updates for carets whose computed index changed after a data node or block insert or remove. Update carets before the document event is dispatched and dispatch caret updates after it
- [ ] 4.4 Drop the segments of removed nodes and blocks; when none are left, the index is null. Keep the `@todo` about moving the caret after its block is removed
- [ ] 4.5 Write a `dom-adapters` test: with the caret at offset 2, a remote insert of 3 characters at offset 0 should leave the DOM caret at offset 5

## 5. Core: splitting

- [ ] 5.1 Write a failing test for `splitBlock` against the real model (`BlockManager.spec.ts` mocks it): splitting a block with text nodes at `items.0` to `items.4` inside `items.1` should keep only `items.0` and the first part of `items.1`, and move the rest in order; undoing all of its steps should restore the block. Then remove the inputs after the split from last to first. `undo-group-by-task` (#201, implemented in #221) makes the same change for another reason; if it has landed, only add the test

## 6. End-to-end

- [ ] 6.1 Add a test-only e2e fixture tool with one input per `items.N.content` and page controls to insert and remove items
- [ ] 6.2 Write e2e tests with it: typing into an item after an item is inserted before it, and after one is removed before it, should change that item in both the DOM and the model; check they fail on `main`
- [ ] 6.3 Add e2e tests: the caret stays in its item when an item is inserted above it remotely; typing into an item after a remote insert before it; deleting a selection across two items after an item is inserted above them
- [ ] 6.4 Run the full e2e suite in Chromium and WebKit

## 7. Docs and wrap-up

- [ ] 7.1 Update `docs/input-handling.md`, `docs/model.md` and `docs/diagrams/block-adapter-input-flow.mmd`: inputs are bound by internal node id, keys are translated at the boundaries
- [ ] 7.2 Update `docs/diagrams/caret-selection-flow.mmd` and `docs/model.md`: carets are anchored by block and node id and have no index once the node or block is removed
- [ ] 7.3 Run `yarn lint` and the tests of `model`, `model-types`, `sdk`, `core`, `dom-adapters`, `collaboration-manager`
- [ ] 7.4 Run `openspec validate internal-node-ids --type change`, then check off this task
