## Why

Inputs and carets are bound to block data by key path (`items.2.content`). Inserting or removing an array element changes the paths of every element after it, but the model's node listeners, the DOM `InputsRegistry` and the carets keep the old ones: in a List, after Enter adds an item above B, typing into B goes to the wrong item and is drawn in another input. This blocks every tool whose data holds an array of inputs (List, Checklist, Table, nested lists), for local, remote and undo changes alike, once `add-data-node-operations` (#211) makes array changes collaborative and undoable.

## What Changes

- The model gives every text and value node an internal, opaque node id, unique within the model instance. Ids are never serialized, never put into collaboration operations or saved data, and never exposed to tools.
- The model computes a node's current key on demand (from links to its parent container), and can translate key → id and id → key. Both translations are cached per block, and the cache is cleared on any change to the block's structure, including nodes created by `insertText` or `updateValue` on a missing key.
- Model events don't change. Each event carries the node's current key, computed when it is dispatched, and adapters translate that key to an id when they handle the event.
- Adapter plugins receive a node-identity service for the translations. `EditorAPI`, which tools receive, does not get it.
- `InputsRegistry` is keyed by node id instead of data key. Because nothing in the adapters is stored by key, nothing needs re-keying when array elements shift.
- Carets are anchored by block id, and carets that point into a text node also by node id, with one anchor segment per input a selection covers. Their index is computed when read, so local and remote carets and selections stay in their own blocks and text nodes when blocks or array elements shift. Text edits move the offsets of every caret in that text, not only the current user's; only the current user's caret on their own edits is left to the adapter, as today. Every caret whose index changes sends an update event, after the event of the change itself. Remote carets aren't synced between clients yet; this keeps them correct for when they are. Segments of removed nodes or blocks drop out; when none are left, the caret falls back to the block, or to the previous block when the block was removed.
- Undoing a removal inserts the data with new node ids. Restoring the old ids on undo, which future comment anchors may need, is left to a follow-up change.
- The SDK base adapter runs its own model update handling before notifying the tool with `KeyAdded`, `KeyRemoved` or `ValueNodeChanged`. On removal the adapter unregisters the removed node's inputs first, so a tool's `setInput(key, undefined)` in its `KeyRemoved` handler can't hit the element that has shifted into that key.
- `setInput(key, element)` binds only to an existing node and throws for a missing key, as it does today. Tools create the node with `registerTextInputKey` and attach the input on `KeyAdded`.
- The update function returned by `registerValueKey` follows its node: it remembers the node id instead of the key, and does nothing once the node is removed.
- Splitting a block removes the inputs after the split from last to first. Today it goes first to last by key, so in a block that stores text nodes directly in an array each removal shifts the keys still to be removed, and wrong entries stay behind.
- **BREAKING** (`@editorjs/dom-adapters`): the public `DOMBlockToolAdapter.getAttachedInputs()` and `getInput(key)` are removed. Neither has had a caller since `CaretAdapter` switched to `InputsRegistry` (#127), and neither is part of the SDK adapter contract. Adapters look inputs up in the registry, so nothing keyed by id is exposed to tools.
- Tools, `EditorAPI`, collaboration operations, undo and the saved data format stay key-based. Their APIs and formats don't change; operations and undo entries from nodes in shifted array items now get the correct key.

## Alternatives Considered

- **Shift stored keys on array inserts and removes.** Rejected: every place that stores a key (the model's listeners, the registry, carets, future comment anchors) would need its own copy of the shift rule, and each copy can drift from the tree.
- **Re-attach inputs in the adapter on structure events.** Rejected: it is the same shift rule, kept in the adapter only, and it leaves the model's listeners and the carets stale.
- **Ids exposed to tools, operations and saved data.** Rejected: ids local to one model don't mean anything to another client or after a reload, and tools work with keys.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `model`: block data nodes get an internal identity, with key ↔ id translation and keys computed on demand. Carets are anchored by block and node id.
- `sdk`: adapter plugins receive a node-identity service that tools don't, block tool adapters update their state before notifying tools, and `registerValueKey` updaters follow their node.
- `dom-adapters`: the input registry is keyed by node id.
- `core`: splitting a block works when it stores text nodes directly in an array.

## Impact

- Code: `packages/model` (`BlockNode`, `EditorDocument`, `EditorJSModel`, `CaretManagement`), `packages/model-types` (`NodeId` type), `packages/sdk` (adapter plugin params, `BlockToolAdapter`), `packages/core` (passing the service to the adapter plugin, `BlocksManager.splitBlock`), `packages/dom-adapters` (`InputsRegistry`, `DOMBlockToolAdapter`, `CaretAdapter`, and `FormattingAdapter`, which finds inputs through `CaretAdapter.findInput`).
- Depends on: `add-data-node-operations` (#211) and `add-tool-input-events` (#209, which itself builds on #208), both implemented first. #209 reads the keys in `editorjs:keydown` from `InputsRegistry`; this change switches them to the node's current key.
- `collaboration-manager`: no code changes, and no node id can reach operations. But operations built from events of nodes in shifted array items now carry the node's current key instead of the stale one, which fixes edits landing in the wrong item on other clients.
- Docs: `docs/input-handling.md`, `docs/model.md` and `docs/diagrams/block-adapter-input-flow.mmd` describe inputs bound by data key; `docs/model.md` and `docs/diagrams/caret-selection-flow.mmd` describe carets by key. They need notes that inputs and carets are bound by node id internally. Nothing in `docs/` is superseded.
