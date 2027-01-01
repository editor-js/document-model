## Context

`BlocksUI` (`packages/ui/src/Blocks/Blocks.ts`) makes the blocks holder the single `contenteditable` editing host. It:

- listens to `beforeinput`, always calls `preventDefault()`, and re-dispatches a `BeforeInputUIEvent` on the `EventBus`, which each `DOMBlockToolAdapter` turns into model operations with a fixed default per `inputType` (`insertParagraph` → `api.blocks.split`);
- listens to `keydown`, dispatches `KeydownUIEvent { nativeEvent }` on the bus first, and stops its own handling (undo/redo) when a listener called `preventDefault()` on the native event. The shortcuts plugin uses this to claim keys.

Because the holder is the editing host, the browser targets `keydown` at the holder. A tool's elements are *below* the target, so they are not on the propagation path at all — neither capture nor bubble listeners on them fire. This was confirmed in Chromium with a nested `contenteditable` inside an editable holder: only the holder's listener ran, with `eventPhase === AT_TARGET`; a Playwright run in Chromium and WebKit confirmed that while the caret is in an input, `keydown` has the holder as both `target` and `currentTarget`. While the caret is in editable content, focus is on the holder and every `keydown` has the holder as its target. Keys pressed on a focusable element inside a block — a plain `<button>`, a native `<input>`/`<textarea>`/`<select>`, an ARIA widget such as `role="button" tabindex="0"`, a button in a `contenteditable="false"` island — also bubble through the holder and reach `ui:key-down`, but with that element as the target. Chromium and WebKit keep the document selection where it was when focus moves to such an element, so the selection can still point into an input of a different block (confirmed: caret in block A, keyboard focus on a plain button in block B, Enter → holder `keydown` with `target === button`, the selection anchor still in A, and the button's activation firing). `isContentEditable` does not tell these cases apart: it is inherited from the holder, so a plain `<button>`, `<input>`, `<textarea>`, `<select>` or `role="button"` element inside it reports `true` (confirmed in Chromium); only elements under a `contenteditable="false"` island report `false`. Editor chrome (toolbar, inline toolbar) is attached beside the holder, so its keys never reach `ui:key-down`.

Pointer events (`click`, `pointerdown`) are unaffected: they target the element under the pointer, so tools can already listen for those on their own nodes.

Tools receive `adapter`, `api`, `data`, `config`; they do not receive the `EventBus`. Their only event channel today is `adapter.addEventListener('adapter:updated', …)`.

`Core.initialize()` initializes the rendering adapter plugin (`DOMAdapters`) before any other plugin (`packages/core/src/index.ts`, `#initializeAdapter()` then `#initializePlugins()`). The `EventBus` is an `EventTarget`, so listeners run in registration order.

## Goals / Non-Goals

**Goals:**

- A tool can take over any key in its own block without a new API per key.
- Tool authors use the DOM event APIs they know: `addEventListener` on their elements, delegation from a wrapper, `preventDefault()`.
- Tools get the model position (data key and offsets) along with the event, so they don't have to map DOM selections to the model themselves.
- Existing tools and plugins behave exactly as today.

**Non-Goals:**

- Forwarding `beforeinput`. See decision 5.
- New defaults for line breaks. Block merging on Backspace/Delete is [#208](https://github.com/editor-js/document-model/pull/208) (`merge-blocks-on-delete`), which lands before this change and adds it to the adapter's `beforeinput` handling.
- Forwarding keys for selections spanning several blocks. Those stay with the editor's default handling.
- Non-DOM adapters. This is a `@editorjs/dom-adapters` feature; keyboard input is a DOM concern.
- Re-keying inputs when array data shifts: [#213](https://github.com/editor-js/document-model/pull/213) (`internal-node-ids`). It lands after this change, which doesn't need it; the List tool needs both.

## Decisions

### 1. One forwarded event, the raw `keydown`, not a hook per intent

Tools get every `keydown` in their block and decide what to handle. A new behaviour is a new branch in the tool's listener, not a new API.

Two deliberate exceptions to "every":
- **Lone modifiers are skipped.** A `keydown` whose `nativeEvent.key` is `Shift`, `Control`, `Alt` or `Meta` is not forwarded. Tools read modifiers from the flags of the key they handle (`shiftKey` on Tab, `metaKey` on Enter), so the modifier's own `keydown` carries nothing for them; skipping it saves a selection lookup and an event allocation. Combinations are unaffected: Shift+Tab still arrives as `Tab` with `shiftKey` set.
- **Auto-repeat is forwarded on purpose.** Holding Backspace across several List items or holding Tab to keep indenting must run the tool's logic on every repeat. A tool that wants to ignore repeats checks `nativeEvent.repeat`.

The remaining cost on the typing path — one selection lookup and one `CustomEvent` per forwarded key — is accepted.

*Alternative rejected: one hook per intent* (`split`, `merge`, `indent`, `line-break`). Every new key would need a new API.

### 2. Dispatched as a DOM `CustomEvent` on the tool's input element

```ts
import type { DataKey, TextRange } from '@editorjs/sdk';

export const EditorKeydownEventName = 'editorjs:keydown';

export interface EditorInputEventDetail<E extends Event> {
  /** The real, trusted browser event */
  nativeEvent: E;
  /** Data key of the input holding the selection start */
  key: DataKey;
  /** Selection offsets inside `key`; collapsed caret → [n, n] */
  range: TextRange;
  /** Every input of this block the selection touches, in document order */
  inputs: Array<{ key: DataKey; range: TextRange }>;
}

export class EditorKeydownEvent extends CustomEvent<EditorInputEventDetail<KeyboardEvent>> {}

declare global {
  interface HTMLElementEventMap {
    'editorjs:keydown': EditorKeydownEvent;
  }
}
```

The detail type is generic over the native event so a later `editorjs:beforeinput` can reuse it.

The adapter dispatches on the input element registered for `key` (`bubbles: true`, `cancelable: true`). So:

- a single-input tool can listen on the input or on its wrapper;
- a multi-input tool (List) listens once on its wrapper, and reads which item from `event.target` (DOM) or `detail.key` (model);
- `dispatchEvent` returning `false` is the "handled" signal.

`detail.key` and every `inputs[].key` are read from `InputsRegistry` when the event is dispatched, never stored. [#213](https://github.com/editor-js/document-model/pull/213) (`internal-node-ids`) changes the registry to hold node ids, so it also switches this lookup to `resolveKey(blockId, nodeId)`.

*Why not dispatch on the adapter (`adapter.addEventListener('adapter:keydown', …)`)?* It would work, but makes tool authors subscribe to a non-DOM object. Dispatching on the element costs the same: the adapter already knows the element via `InputsRegistry`.

*Why not re-dispatch a copy of the native event (`new KeyboardEvent('keydown', …)`) on the element?* The copy would be untrusted, and a copy named `keydown` bubbling up to the holder would re-enter `BlocksUI`'s own listener. A distinct event type carrying the real event avoids both.

*Why the `editorjs:` prefix:* it can't collide with native event names, and it names the product, so it is unlikely to clash with events from other code on the page.

### 3. Routing follows the document selection

At `keydown` time the adapter first checks the native event's target, then reads the document selection:

- the native event's target is not its current target (the blocks holder whose listener dispatched `ui:key-down`) → nothing is forwarded. Focus is on a focusable element inside a block (native control, ARIA widget, island button, anything with `tabindex`), and the selection may be left over in another block; forwarding would let that block's tool cancel Enter and edit it while the element's own activation never runs. A tool that renders such an element gets its keys the ordinary way, since the element is focused and is the event target.

  The check is an identity check, `nativeEvent.target === nativeEvent.currentTarget`, not a list of excluded controls: a list (`button`, `input`, `select`, `textarea`, `[role=button]`, …) would always miss something — other ARIA roles, arbitrary `tabindex` elements, custom elements. `isContentEditable` is not usable either, because it is inherited from the holder (see Context). No reference to the holder element is needed: `BlocksUI` dispatches `ui:key-down` synchronously from the holder's own `keydown` listener, so during dispatch `nativeEvent.currentTarget` is the holder, and `target === currentTarget` holds exactly when the key went to the holder itself rather than to a focusable element nested in it (confirmed in Chromium, WebKit and Firefox, which this change adds to the e2e matrix). Getting the holder from `BlocksHolderRenderedUIEvent` instead would couple `@editorjs/dom-adapters`, which depends only on `@editorjs/sdk` and `@editorjs/dom`, to `@editorjs/ui`, where that event lives. If a different UI ever dispatched `ui:key-down` from another listener (on `document`, say), `currentTarget` would not be the key's target and nothing would be forwarded, so the check fails safe. A side effect: a separate editing host a tool nests inside a `contenteditable="false"` island gets no forwarded keys, which is acceptable because it is outside the holder's editing model;
- the native event is already default-prevented → nothing is forwarded. Something claimed the key before it reached the holder, such as an open ui-kit popover that handles arrow keys in the capture phase, and the claimed-key rule (decision 4) applies to this listener too;
- a collapsed caret, or a selection whose start and end are both in inputs of the same block → that block's adapter dispatches, on the input holding the selection start;
- a selection spanning blocks, or one outside any registered input → nothing is forwarded. A selection that only touches the start of the next block doesn't span blocks (decision 6).

### 4. Cancelling cancels the native event

If the tool cancels `editorjs:keydown`, the adapter calls `nativeEvent.preventDefault()`. That:

- stops the browser default (focus moving on Tab);
- on desktop browsers, suppresses the `beforeinput` that the key would produce, so `DOMBlockToolAdapter`'s default (split, delete) does not run;
- marks the key as claimed for everything that runs later. `BlocksUI` already checks `defaultPrevented` before undo/redo. The shortcuts plugin doesn't, so this change makes it return early on a claimed key.

The event bus still delivers a claimed key to every listener, so this works only if each plugin checks `defaultPrevented` itself. Today `docs/plugins.md` tells plugin developers how to claim a key but not to check for one that is already claimed. This change writes the rule down where they will look: the sdk spec, the `KeydownUIEvent` JSDoc, and the "Keyboard input" section of `docs/plugins.md`.

Not cancelled: everything runs exactly as today. No change to the adapter's `beforeinput` handling is needed.

### 5. `beforeinput` forwarding is deferred

`keydown` is the only signal for keys that don't change text (Tab, arrows, Escape), and on desktop it covers Enter and Backspace too. It is unreliable where text input doesn't come from physical keys: Android virtual keyboards report `Unidentified`/229 for Enter and Backspace, IME composition commits on Enter, and context-menu or voice edits fire no `keydown` at all. `beforeinput` names those actions by `inputType`.

Shipping `keydown` first keeps this change small. An `editorjs:beforeinput` with the same detail shape can be added later without breaking tools that only listen to `editorjs:keydown`. The cost until then: on Android and during IME input, a tool's Enter/Backspace handling may not run and the editor's default applies.

### 6. Forwarding is registered once, by the `DOMAdapters` plugin, so tools run before plugins

Per-block adapters are created when blocks are added, after every plugin is initialized, so a per-adapter `ui:key-down` listener would run *after* plugin listeners such as shortcuts. Instead the `DOMAdapters` plugin subscribes once in its constructor — before `#initializePlugins()` — resolves the selection to a block, and asks that block's adapter to dispatch. A tool that cancels a key therefore wins over a plugin shortcut bound to the same key, and a tool that doesn't cancel leaves the key to plugins.

The selection is resolved with the `Range` → `Index` logic that [#208](https://github.com/editor-js/document-model/pull/208) (task 6.1) extracts from `CaretAdapter`, called with the current selection's range, so there is one implementation of clipping and document order. The saved caret is not used, because `selectionchange` is asynchronous and can lag behind a key press. The adapter then looks up the input elements and forwards only if all segments belong to one block and both ends of the range are inside its inputs: the `Index` lists only touched inputs, so a selection ending in a block without inputs would otherwise look like a single-block one. If #208 doesn't land first, this change does the extraction.

**A selection ending at the start of the next input.** In Chromium and WebKit, a triple-click on an input selects up to offset 0 of the next one, in the same block or in the next block; in Firefox it stays inside the input. Taken as it is, a triple-click on the last item of a List would count as a selection across blocks and not be forwarded, and one on any other item would list the next item in `inputs` as `[0, 0]`. So the last segment is dropped before routing when all of these hold:

- it is collapsed at offset 0 of its input;
- the selection starts at offset 0 of an input;
- at least one of the remaining segments is not collapsed;
- no block without text inputs lies between that segment's block and the one before it.

When a segment is dropped, the end of the range has to be inside that segment's input instead of the block's inputs.

A selection starting in the middle of an input is not shortened. From "Hel|lo" to the start of the next item, the user has selected the boundary between the items, and a List may want to join them, as the editor does for blocks.

The rule is `CaretAdapter.dropNextInputStart`, added by [#220](https://github.com/editor-js/document-model/pull/220), which uses it for `beforeinput` target ranges too. So the tool and the editor's default always agree on what is selected.

### 7. Keys during IME composition are not forwarded

The adapter does not forward a `keydown` when `nativeEvent.isComposing` is `true` or `nativeEvent.keyCode === 229`. Cancelling a composing key would not stop the IME — `preventDefault()` on it does not prevent the commit — while `BlocksUI` and plugins would still treat the key as claimed, so a tool that forgot to check `isComposing` would break input for IME users. The shortcuts plugin already skips composing keys; this makes forwarding consistent with it.

`keyCode === 229` is checked as well because WebKit is known to fire the `keydown` for the Enter that commits a composition after `compositionend`, with `isComposing` `false` but `keyCode` 229; checking `isComposing` alone would let that Enter through. This is documented browser behaviour, not verified here, since Playwright cannot drive a real IME.

*Follow-up:* composing input becomes reachable for tools through `editorjs:beforeinput` (`insertCompositionText` and the commit), tracked on the board as "Forward beforeinput to block tools". Revisit this rule when that lands.

## How a List tool would use it

```ts
this.#wrapper.addEventListener('editorjs:keydown', (e) => {
  const { nativeEvent, key, range } = e.detail;   // composing keys are never forwarded

  switch (nativeEvent.key) {
    case 'Enter':                    // split the item / unindent / exit list
      if (nativeEvent.shiftKey) return;
      this.#onEnter(key, range);
      e.preventDefault();
      break;
    case 'Backspace':                // at item start: merge into previous item
      if (range[0] === 0 && range[1] === 0 && this.#onBackspaceAtStart(key)) e.preventDefault();
      break;
    case 'Tab':                      // leave Tab alone if nothing to indent
      if (this.#indent(key, nativeEvent.shiftKey)) e.preventDefault();
      break;
  }
});
```

## Risks / Trade-offs

- **Mobile and IME gaps** (decision 5). Tools relying on Enter/Backspace get the editor's default on Android and during composition until `beforeinput` is forwarded. With [#208](https://github.com/editor-js/document-model/pull/208) in place that default includes merging: on those inputs a List cannot pre-empt it, so Backspace at the start of an item merges the List block into the block before it instead of merging the item into the previous item.
- **Tools can break baseline editing.** A tool that cancels every `keydown` blocks typing in its block on desktop. That is the point of the API; the docs must say "cancel only what you handle".
- **Keyboard traps.** A tool cancelling Tab unconditionally keeps focus in the editor. The guidance is to cancel only when the tool actually acts, but it is not enforced.
- **Bubbling across nested blocks.** If blocks are ever nested, an outer tool's wrapper listener would see inner blocks' events. Nothing is nested today; a tool can check `detail.key` or call `stopPropagation()`.
- **`detail.key` correctness depends on [#213](https://github.com/editor-js/document-model/pull/213) (`internal-node-ids`).** Until it lands, keys come from the `InputsRegistry`, so a tool with array data (List) gets stale keys for items after an inserted or removed one; `event.target` remains correct. #213 lands after this change and switches the keys to current ones; until then, only tools with array data, such as List, are affected.
- **Ordering relies on plugin initialization order.** If core ever initializes the adapter after other plugins, tool-first ordering silently flips. A spec scenario pins it.

- **Enter on a plain button in Firefox.** Firefox doesn't activate a button inside editable content on Enter. It sends `insertParagraph` to the editing host at the selection, so the block holding the selection is split. This happens in any `contenteditable` and before this change too. Tools avoid it by rendering their controls under `contenteditable="false"`; the docs say so.

## Open Questions

- Should `editorjs:keydown` also be forwarded for selections spanning blocks (to the block holding the focus end), for tools that want to react to, e.g., Tab over a block selection? Proposed: no, until a use case appears.
