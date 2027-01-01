## Context

Block data is a tree of objects and arrays whose leaves are `TextNode`s and `ValueNode`s, addressed by dot-path keys (`items.2.content`). Four things hold keys today:

- `BlockNode` captures a node's key in its event listener when the node is created, and re-dispatches the node's events with it.
- `InputsRegistry` maps `(blockId, dataKey)` to the input element.
- The update function returned by `BlockToolAdapter.registerValueKey` remembers the key it was created with.
- The caret stores a key in its `Index`.

Three more places hold a position for a short time: `BlocksManager.splitBlock` removes a list of keys one by one, which this change fixes, and the link tool and the adapter's split handling keep one across user input or a frame, which it doesn't (see Risks).

Array inserts and removes shift the keys of later elements, and none of those holders follow. Writes into the model are not affected, because they resolve the key against the current tree. Everything recorded from events is: a node in a shifted element emits the key it was created with, so undo entries and collaboration operations built from its events carry a wrong key from the start. Computing keys at dispatch fixes them too.

Fixing this by shifting the stored keys would need the same shift rule in every place that stores a key: the model's listeners, the registry, the value updaters, the carets, and every future holder such as comment anchors. Each one is a copy that can miss a case, like nested arrays or batched changes, and drift from the tree. Ids don't change when elements shift, so nothing has to follow, and keys are computed from the tree when they're needed.

Collaboration operations, undo and saved data are key-based, and this change leaves them as they are. It builds on `add-data-node-operations` (#211), which turns data node inserts, removes and value changes into operations and makes them undoable; before it, array changes are local only. Undo is implemented twice: core's `UndoRedoManager` for single-user editing calls the model directly, and the collaboration manager, an external plugin, applies inverse operations through `EditorAPI`. In both, undoing a removal is a plain insert of the removed data, indistinguishable from any other insert.

## Goals / Non-Goals

**Goals:**

- Inputs stay attached to their own node across array inserts and removes, whether the change is local, remote or an undo.
- No key is stored inside the model's event dispatch, the carets or the adapters (including value updaters), so nothing has to be re-keyed.
- Carets, local and remote, stay in their own text node across array inserts and removes.
- Node ids never leave the model and adapter layer: tools, `EditorAPI`, operations and saved data keep using keys.

**Non-Goals:**

- Ids stable across clients or reloads. Ids are unique within one model instance only.
- Comments themselves. This change only provides the identity they will build on.
- Sending carets to other clients and drawing remote carets. The model keeps every caret anchored, but syncing them is a separate change.
- Restoring node ids on undo. Undoing a removal is a plain insert, so the restored nodes get new ids. See the follow-up note below.

## Decisions

### Ids live on data nodes, not containers

The model assigns an id to every `TextNode` and `ValueNode` when it is created. Inputs and carets point at leaves, so ids on objects and arrays aren't needed.

### Keys are computed from parent links, never stored

`BlockNode` keeps a `WeakMap` from each container and node to its parent:
- an object child stores its key, which never changes;
- an array child stores none, and its position is read with `indexOf` when the key is needed.

Every container gets a link, including the ones created implicitly: writing to `items.0.content` in a block without `items` makes keypath `set` create both the array and its first element. Without links for those, the new node would have no key and its events would be lost.

`keyOf(node)` walks up to the block's root.

Parent links don't disappear when a node is removed, so removal is handled in two places:
- **By id:** whenever a node leaves the data, the model deletes the ids of every node under it from the `id ↔ node` maps, before any event of that change. That isn't only `removeDataNode`. Replacing a node does it too, and so does filling a key that holds `undefined`, or creating something inside such a key: #211 treats it as missing, so `createDataNode`, `insertText` and `updateValue` drop the old `ValueNode` without a `DataNodeRemoved`. `resolveKey` then returns undefined for them, and the model doesn't keep removed nodes in memory.
- **By node:** at each level, `keyOf` checks that the parent still holds the child: `indexOf` finds it in an array, or `parent[key]` is that child in an object. If not, the node has no key, and its listeners dispatch nothing. The object check matters when the node at a key is replaced: the old node must not report the new node's key.

Listeners compute the key when they dispatch, instead of capturing it at creation. #211 already needs the current key of a node in one place, when it replaces one, and searches the block's data for it. `keyOf` replaces that search, so there is one way to get a key.

**Alternative:** store each node's key and shift it with a shared rule on every insert or remove. Rejected because it is re-keying again, with state that can drift from the tree.

### Translations are cached in the model and invalidated on structure changes

Per block, the model keeps `id → key` and `key → id` caches, filled on lookup. Any change to the block's structure clears that block's caches before its event is dispatched: data node inserts and removes, and nodes created by `insertText` or `updateValue` on a missing key, which dispatch no `DataNodeAdded`. Text and value edits of existing nodes don't. The keystroke path therefore hits the cache, and invalidating is always correct.

Adapters may cache ids, which are stable, but never keys.

**Alternative:** shift the cached keys on every insert or remove instead of clearing them. Rejected: the cost is about the same (O(cached entries) per change, against O(depth × array length) for each lookup after a change), but it brings back the shift rule. A cleared cache can't be wrong, because a miss always recomputes from the tree.

### Ids are opaque strings

The type is `NodeId = Nominal<string, 'NodeId'>`, like `DataKey`, generated by a counter per model instance. It is a string rather than a node reference so adapters never touch model internals, and so ids keep working if the model ever moves off the main thread. Being nominal, it can't be mixed up with a key by accident.

`NodeId` lives in `model-types`, so the model uses it without depending on the SDK. `@editorjs/sdk` re-exports it, and exports `NodeIdentityAPI` and `EditorjsAdapterPluginParams` next to `EditorJSAdapterPlugin`; `dom-adapters` imports them from there, as it does the rest of the adapter contract. The SDK has a single entry point, so tools can see these types. What keeps ids from tools is the runtime: only adapter plugins receive the service, and nothing else returns or emits an id, so an id a tool made up resolves to nothing it can use.

**Alternative:** a separate entry point such as `@editorjs/sdk/adapter`, to keep the types out of tools' imports. Not worth the extra package exports and build setup, since the runtime boundary is what protects ids.

### Events stay key-based; adapters resolve the key

Model events are not changed and carry no ids. The key in an event is computed when the event is dispatched, so it is the node's current key, and adapters handle events synchronously. An adapter resolves the event's key with `resolveId` when it needs the node's id; on the keystroke path that is a cache hit.

A key computed at dispatch is only correct if the event is dispatched synchronously with the change, and stays correct only until the next change; otherwise a later change in the same tick could shift the node first. A listener that shifts items or blocks while an event is being delivered breaks this for the listeners after it, so the adapter contract forbids it (see Risks). On `main`, `createDataNode` dispatches `DataNodeAdded` in a microtask, and #211 (D2) makes it synchronous on a built block, which is one reason this change depends on #211.

Data nodes created while a block is being built still dispatch in a microtask, after `BlockAdded`, whose listeners may already have changed the block. #211 handles that: such an event carries the node's data as it is when it's dispatched, and is skipped when the node has been removed or replaced, because the new node has already sent its own. Its key is a top-level one, which never shifts, so nothing changes here.

`DataNodeRemoved` is the exception: when the adapter handles it, the removed key may already belong to the next element. Instead of resolving it, the adapter unregisters every id of that block for which `resolveKey` returns undefined.

**Alternative:** carry the id in the event detail as `$id`. Rejected: adapters and tools both receive events through `api.document.onUpdate`, so tools would see the id, and stripping it for tools would strip it for adapters too. Events are also rebuilt in `BlockNode`, `EditorDocument` and `EditorJSModel`, so every layer would have to forward it.

### Adapter plugins get a node-identity service; tools don't

Plugins are constructed with a params object, `EditorjsPluginParams` (`{ config, api, eventBus }`). Adapter plugins get their own params type with an extra `nodeIdentity` field, and core's `#initializeAdapter` fills it; other plugins keep `EditorjsPluginParams`:

```ts
interface EditorjsAdapterPluginParams extends EditorjsPluginParams {
  nodeIdentity: NodeIdentityAPI;
}

interface NodeIdentityAPI {
  /** Id of the node at the key, or undefined when there is no such node or block */
  resolveId(block: BlockId, key: string): NodeId | undefined;
  /** Current key of the node, or undefined when it or its block has been removed */
  resolveKey(block: BlockId, id: NodeId): string | undefined;
}
```

Both lookups return undefined for an unknown block instead of throwing, as `resolveBlockIndex` does today: adapters, value updaters and carets may ask about a block that has just been removed.

`EditorAPI` doesn't get it, so tools can't see ids. Only adapters translate between keys and ids. The DOM adapter plugin hands the service to what needs it (`CaretAdapter`, and `DOMBlockToolAdapter`, which passes it to the SDK's base `BlockToolAdapter`), for example by binding it in its IoC container as it does for `CaretAdapter` and `FormattingAdapter`.

### The input registry is keyed by id

`InputsRegistry` holds `Map<BlockId, Map<NodeId, HTMLElement>>`, and a `WeakMap` from element to its block id and node id for lookups from the DOM. The two always mirror each other: registering an element first clears its previous id, and the element previously registered for the node.

| Path | How it uses the registry |
|---|---|
| `setInput(key, el)` | `resolveId(key)`, then register the element under that id. Throws before registering anything when the key has no node. |
| `setInput(key, undefined)` | While `KeyRemoved` for that key, or for a key above it, is being dispatched: nothing, the adapter has already unregistered the removed node's inputs. Otherwise: `resolveId(key)` and unregister that id, or nothing when the key has no node. |
| Model text event | `resolveId(event key)`, then find the element by that id. |
| `beforeinput` | Which inputs an event affects, and which adapter acts on it, doesn't change (#208). The range is converted to an `Index` through `CaretAdapter`, which translates ids to keys (see its rows), so its keys are current when the event is handled, and the edits made for it change only text or go through `api.blocks.merge`, so they stay current. An input whose node has no key is skipped. |
| Collapsed caret for Backspace and Delete (#208) | The adapter looks for the registered input that holds the DOM caret. element → id → `resolveKey`, and no caret when there is no key. Without this a node id would be compared with data keys, and Backspace or Delete at the edge of an input would stop merging. |
| `DataNodeRemoved` | Unregister every id of the block for which `resolveKey` returns undefined. |
| `CaretAdapter` (selection → index) | element → id → `resolveKey`. |
| `CaretAdapter` (index → selection) | `resolveId(index.dataKey)` → element. |
| `CaretAdapter.findInput(blockIndex, key)`, also used by `FormattingAdapter` | Block index → block id as today, then `resolveId(key)` → element. |
| `editorjs:keydown` (#209) | element → id → `resolveKey` for `detail.key` and every `inputs[].key`, when the event is dispatched. |

These are the readers known now. `NodeId` is a string, so passing one where a key is expected still compiles; every reader of the registry has to be checked when this is implemented.

`FormattingAdapter` needs no change of its own. It stores no keys: for a `TextFormatted` or `TextUnformatted` event it finds the input through `findInput` and reads fragments through `EditorAPI` with the event's key, all in the same tick, so the key is current. Ids only matter where something is kept between events, which is the registry and the carets.

### Adapters update before notifying the tool

For a model event of its block, the SDK base adapter calls the subclass's `handleModelUpdate` first, then dispatches `KeyAdded`, `KeyRemoved` or `ValueNodeChanged` to the tool. Today the order is the reverse. The rule is the same for all three: the adapter updates its own state, then the tool reacts.

Removals need it. On `DataNodeRemoved` the adapter unregisters the removed node's inputs before the tool hears about it, so the tool's `setInput(key, undefined)` in its `KeyRemoved` handler is a no-op. It is a no-op for every key at or under the removed one: removing an item dispatches `KeyRemoved` for `items.1`, while the tool detaches `items.1.content`. Resolving that key would hit the wrong input, because it may already belong to the next array element.

`KeyRemoved` is dispatched by the SDK base class after `handleModelUpdate` has returned, so the base class tells its subclasses which keys are being removed. It keeps them in a stack: a tool may remove another key in its handler, and the outer key must still be known when the nested dispatch ends.

For a removed node, a tool may detach only inside its `KeyRemoved` handler; the adapter contract forbids doing it later, for example when an exit animation ends. A late call carries only a key, so the adapter can't tell it from a detach of the element now at that key, and would unbind that one. It is never needed, because the adapter has already unregistered the input. A tool detaching an input of a node that still exists, outside a removal, resolves the key as usual.

The flow stays user input → model update → DOM update:
- The adapter's step touches only the registry, never the DOM; the tool still adds and removes its elements.
- Between the adapter unregistering an input and the tool removing its element, the element is in the DOM but unbound. Both steps run synchronously in one dispatch, so no input or selection change can happen in between.
- A tool that keeps a removed input around asynchronously, for an exit animation for example, should disable it in the `KeyRemoved` handler, since typing into it no longer reaches the model, and only remove the element when it is done.

Nothing depends on the old order: `DOMBlockToolAdapter.handleModelUpdate` handles only text events, which produce no tool events.

**Alternative:** detach by element with a new `removeInput(element)`, which is exact at any time. Not added, because the late call is never needed; it can be added if a tool turns out to need it.

### Carets are anchored by id

A caret whose index has a block stores an internal anchor instead of the block index and key. The anchor is a list of segments, one per input the selection covers: `{ blockId }`, plus `nodeId` and `textRange` when the segment points into a text node. A caret in one input has one segment; a composite selection across inputs or blocks, built by `CaretAdapter` with `Index.fromCompositeSegments`, has one per input. `Caret.index` is computed from the anchor when read: for each segment, the block index from the block id and the key from `resolveKey`, giving a composite index when there are several. `Caret` has no access to the document, so `CaretManager` gets a resolver for both from `EditorJSModel`. `update(index)` translates the incoming index to an anchor. The caret's serialized form and `CaretUpdated` events keep the key-based `Index`, so the collaboration manager and the adapters still see keys.

- **Text changes:** `#updateUserCaretByRemoteChange` resolves the event's key to an id and adjusts the range of the segment with that node id, instead of comparing keys. Today it adjusts only the current user's caret, on other users' edits. It now adjusts every caret on every edit, except the current user's on their own edits, which the adapter or the caller sets, as today.
- **Offsets:** each end of the range moves on its own. An insert moves an end that is after it, and a collapsed caret or a range start that is exactly at it. A removal moves an end after it back by the removed length, and an end inside it to its start. Today both ends shift by the full length whenever the edit starts at or before the range start, so removing text across a caret gives a negative offset, and a removal inside a selection leaves its end past the text.
- **Block inserts and removes:** the computed block index follows the block, so the block-index shift on `BlockAdded`/`BlockRemoved` in `#updateUserCaretByRemoteChange` is removed. That shift skips changes at the caret's own block index, so a remote insert directly above leaves the caret in the new block; this fixes it.
- **Structure changes:** after a data node or block insert or remove, the model dispatches `CaretUpdated` for every caret whose computed index changed. The `CaretManager` keeps each caret's last dispatched index to compare, and lets the model go over all carets.
- **Order:** the model updates anchors and offsets before it dispatches the event of the change, and dispatches `CaretUpdated` after it. Today the caret event goes first, so `CaretAdapter` places the DOM caret in text that doesn't have the change yet, and the browser then moves it again when the text is inserted. `undo-group-by-task` (#201) queues both kinds of events and keeps this order.
- **An index that doesn't resolve:** `update(index)` drops the segments whose block or node doesn't exist, and the caret has no index when none is left. It can happen when a caret is set later than the index was made, for example in an animation frame after a split, or through `SelectionAPI` by a plugin.
- **Who uses the events:** the current user's are used by `SelectionManager`, which turns them into `SelectionChanged` for the inline toolbar, and by `CaretAdapter`, which restores the selection. Both ignore other users' carets. Plugins subscribed through `SelectionAPI.onCaretUpdate` get the updates of every caret and tell them apart by `userId`. Carets aren't synced between clients yet, so for now only the current user's caret exists in practice; a future caret sync gets correct carets without changing the model.
- **An anchored node or block is removed:** its segments drop out of the anchor. When none is left, the caret's index becomes null, and the caret dispatches `CaretUpdated`. Code that removes the item holding the caret, such as merging on Backspace, sets the caret explicitly afterwards anyway.
- **Carets without a block** (document level) keep their `Index` as today.

**Alternative:** shift the caret's key on structure events. Rejected, it is the shift rule again.

**Alternatives for a caret with nothing left to point at:**
- **Keep only the block**, or the previous one when the block was removed. Rejected: `InlineToolbar` and `SelectionManager.applyInlineTool` expect a text position and would throw on a block index, and for the current user the next DOM selection change resets the caret to null anyway.
- **Move to the nearest text.** Better for users, but it is about placing the caret, not about ids: moving or converting a block is a remove and an add, so both would have to restore the caret once the new block has rendered. See Follow-up.

### Inputs bind only to existing nodes

`registerTextInputKey` and `registerValueKey` create a missing node; `setInput` only binds. For a key with no node it throws `NonExistingKeyError`, as today, and registers nothing. Tools register the key first and attach the input when `KeyAdded` arrives, which Paragraph and Header already do.

`setInput` never creates nodes itself. That would be a write caused by rendering, producing an operation and an undo step, and every client rendering the block would create the node concurrently.

**Alternative:** keep an input for a missing key as a pending binding until its node exists. Rejected: the pending binding would be stored by key, so it goes stale when array elements shift and can end up on another element's node. No tool needs it.

### Value updaters follow their node

`registerValueKey` returns a function that updates the value. Today it remembers the key, so after a shift it writes to another element, and after a removal it writes to the next element or creates the value again. It remembers the node id instead and calls `resolveKey` on each call. When the node has been removed, it does nothing. A node replaced at the same key is a new node, so a tool gets a new updater with `registerValueKey` on its `KeyAdded`, as it re-attaches inputs.

### Splitting removes inputs from last to first

`splitBlock` reads the block's inputs, then removes the ones after the split by key, first to last. When text nodes are stored directly in an array (`items.0`, `items.1`), each removal shifts the keys still in the list: splitting five items after the second leaves the fourth behind. Keys such as `items.N.content` aren't affected, because removing an object member shifts nothing. Removing from last to first never shifts a key that is still needed, in nested arrays too, and undoing the split re-inserts them from first to last.

**Alternative:** use node ids in core. Not needed: the list is read and used in one synchronous pass, so the order is enough.

## Risks / Trade-offs

- **Moving or converting a block doesn't keep the carets in it.** Both are a remove and an add, which create new nodes, so those carets end up without an index, as for a removed block. → The block is re-rendered as well, which loses the DOM selection today. A caller that wants the caret kept sets it afterwards.
- **Two places still keep a position across time.** The link tool remembers the caret index when its input opens and applies the link with it on Enter, and the adapter's split handling sets the caret by block index in the next frame. A change in between can shift either. → Not fixed here: a tool can't hold an id, and both need a way to keep a position outside the model, which belongs with comment anchors.

- **A tool can still store a key itself**, for example from `KeyAdded`, and that copy goes stale when elements shift. → Tools can't see ids, so state in the adapter contract that keys are valid only while the event is handled: tools take the key from their current element order, or from `editorjs:keydown`.
- **A subclass's `handleModelUpdate` runs before the tool reacts**, so it can't rely on the tool having attached or detached an input for that event. → Nothing does today; state it in the adapter contract.
- **Adapters must handle events synchronously.** An event handled after a later structure change could have a key that now points to another node. → Adapters already handle model events synchronously. Document it in the adapter contract.
- **A listener can change the document while an event is being delivered.** Inserting or removing array items or blocks at that moment leaves the key or block index in the event out of date for the listeners that get it later, and `undo-group-by-task` (#201) queues events with the key and index from when the change was made. → State in the adapter contract that a listener must not shift items or blocks while it handles a model event. Creating a missing node, as tools do in `KeyAdded`, shifts nothing and is fine. No tool in the repo breaks the rule. The block case already exists on `main` and is not fixed here; see Follow-up.
- **Unregistering on removal calls `resolveKey` for every input of the block**, right after the cache was cleared: O(inputs × depth × array length), so quadratic in a List's length. → Only on `DataNodeRemoved`, and well under a millisecond for typical lists. Removed ids answer at once, because they are pruned; the cost is in the inputs that stay. If it shows up, a cache miss can fill the block's whole cache in one walk of its tree.
- **Undo gives restored data new ids.** Nothing holding an id can follow a removed node back. → Inputs don't care: the tool attaches a new input on `KeyAdded`. Carets have already lost their position. Only future id holders such as comment anchors need it, and they are a follow-up.
- **Undo doesn't bring the caret back** into a restored node: the caret lost its index on removal. → Same as today; restoring the caret on undo is a separate concern of the undo manager.
- **`resolveKey` costs O(depth × array length) on a cache miss.** → Misses only happen after a structure change in that block.
- **Removing `getAttachedInputs()` and `getInput(key)`** breaks an external tool that calls them on its `DOMBlockToolAdapter`. → Neither was part of the SDK adapter contract or the docs, and nothing in the repo calls them. Mention it in the release notes.

## Migration Plan

Implement after `add-data-node-operations` (#211) is implemented, so the remote and undo cases can be tested, and after `add-tool-input-events` (#209), so there is one place that switches the keys of `editorjs:keydown` from the registry to `resolveKey`. #209 builds on #208, which extracts the selection logic both use. Land it in one change: the model and the adapters have to land together, because an id-keyed registry needs the node-identity service and keys computed when events are dispatched.

There is no data migration, since ids are never persisted.

## Follow-up

### Events that are out of date when they are handled

A plugin that reacts to a text event by removing the block it happened in, such as a Markdown shortcut that moves the text into the list above, makes the next block take that index. That block's adapter then handles the text event and draws the text in its own input. The same can happen to items inside a block. This needs its own change after #201, which puts events in the right order but keeps the original key and index.

Preferred option: when a change is made, the model privately remembers the block id and the node ids behind the event's keys, in a `WeakMap` keyed by the event, and adapters ask the identity service for them. Events still expose no ids. While a tool handles `KeyAdded`, its `setInput` for a key in that event binds to the remembered node, or does nothing if the node is already gone.

Rejected: giving tools the current key instead of the original one, which breaks tools that keep their own list of items, and delaying the change itself, because calls such as `text.remove` and `merge` return a result.

### The caret after its item or block is removed

This change leaves the caret without an index, which is what the current user effectively gets today. Whether it should move to the nearest text instead, and how moving and converting a block would then keep it, is still to be decided. The `@todo` about it in `#updateUserCaretByRemoteChange` stays until then.

### Node ids after undo

Restoring node ids on undo and redo needs its own change, before comment anchors rely on ids. Options discussed:

- **Restore token** (preferred so far): `removeData` returns an opaque token. The undo manager passes it back with the inverse insert, and the model reuses the removed nodes' ids. Core's `UndoRedoManager` calls the model directly, so it can keep the token next to the removal event. The collaboration manager would keep the token in a local-only field of the operation and pass it through `EditorAPI.document.insertData`.
- **Ids kept by the undo manager**: the same flow, but with the raw ids instead of a token. Simpler, but the ids cross into `EditorAPI` and an external plugin.
- **Tombstones** (rejected): the model records removals and reuses ids when identical data is inserted into the same block. No API change, but matching by content can revive ids for an insert that isn't an undo.

Comment anchors are shared between clients, while node ids are local to one model, so that change should also decide whether anchors need ids shared across clients or key anchors transformed by OT.
