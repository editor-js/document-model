## Why

Block tools in v3 cannot react to Enter, Backspace, Tab or any other key. The blocks holder is the single `contenteditable` editing host, so the browser targets `keydown` at the holder: listeners on a tool's own elements never fire, in either the capture or the bubble phase (verified in Chromium). Tools also don't receive the `EventBus`. The only consumers of keyboard input are `BlocksUI`, plugins on `ui:key-down`, and `DOMBlockToolAdapter`'s `beforeinput` handling, which always applies its own default — Enter always calls `api.blocks.split`, Tab reaches nobody.

That rules out any tool whose editing model is not "one block = one text field": a List needs Enter to add an item inside the block and Tab to nest it, a Code block needs Enter and Tab to insert characters, a Table needs Tab to move between cells. Editor.js v2 tools did this by listening on their own DOM, which worked because every input was its own editing host. v3 needs an equivalent that fits the single editing host.

## What Changes

- **`@editorjs/dom-adapters` forwards `keydown` to the block tool as a DOM event dispatched on the tool's input element.** `editorjs:keydown` is a `CustomEvent` that bubbles and is cancelable. It carries the real browser `KeyboardEvent` (`nativeEvent`) plus the model position of the selection: the data `key` of the input, the `range` inside it, and every input of the block the selection touches.
- **Tools subscribe with plain `addEventListener`**, on an input or once on their wrapper (the event bubbles, `event.target` is the input element). No new tool interface, no SDK hook per key.
- **Cancelling `editorjs:keydown` cancels the native `keydown`.** On desktop browsers that suppresses the `beforeinput` that would follow, so the editor's default (split on Enter, text deletion on Backspace) does not run; it also stops the browser default (focus moving on Tab), and marks the key as claimed for `BlocksUI` and plugins.
- **Plugins must skip claimed keys, starting with the shortcuts plugin.** Today that plugin runs its handler even when the native event is already default-prevented, so a tool could not override a shortcut. The rule — check `nativeEvent.defaultPrevented` before handling a key — is added to the sdk spec, the `KeydownUIEvent` JSDoc and `docs/plugins.md`, because the event bus does not enforce it for third-party plugins.
- **The block's tool sees `keydown` before plugins.** Forwarding is driven by one listener the `DOMAdapters` plugin registers when it is constructed, which is before other plugins are initialized, so a tool that handles a key wins over a plugin shortcut bound to the same key.
- **Nothing changes when no listener cancels**: today's behaviour is preserved for every existing tool.
- Typed event name and detail are exported from `@editorjs/dom-adapters`, with an `HTMLElementEventMap` augmentation so `addEventListener('editorjs:keydown', e => e.detail…)` is typed.
- **The e2e suite also runs in Firefox.** Forwarding relies on `keydown` targeting the blocks holder, which is confirmed only in Chromium and WebKit, the two browsers the suite runs today.

Not in scope:
- Keys during IME composition (`isComposing`, or `keyCode` 229) are not forwarded at all; tools get composing input once `editorjs:beforeinput` exists.
- Forwarding `beforeinput` (`editorjs:beforeinput`). It is the reliable signal for text-changing actions where `keydown` is not — Android virtual keyboards (key `Unidentified`/229), IME composition, platform word/line deletes, context-menu cut — and can be added later with the same shape. Until then, tools handling Enter/Backspace via `keydown` may not get them on those inputs, and the editor's default runs instead.
- Backspace/Delete merging at a block boundary. [#208](https://github.com/editor-js/document-model/pull/208) (`merge-blocks-on-delete`) adds it in the adapter's own `beforeinput` handling, in the same change, so it is not a follow-up of this one. **#208 lands first**; this change is written against an adapter that already merges on Backspace/Delete. Together they leave a gap: on desktop a tool pre-empts the merge by cancelling `editorjs:keydown` (no `beforeinput` follows), but on Android and during IME input `keydown` is unreliable, so a List cannot pre-empt it and Backspace at the start of an item merges the **blocks** instead of the items. The gap closes only when `editorjs:beforeinput` is forwarded.
- `insertLineBreak` handling (still a `@todo` default).
- Deleting a selection that spans three or more inputs of one block. On `main` the default deletes the whole block, because an input lying strictly between the selection edges triggers `api.blocks.delete`; with two inputs only the text is removed. [#208](https://github.com/editor-js/document-model/pull/208) removes that path, so no separate fix is needed.
- Fixing existing editor bugs that the suite uncovers in Firefox and that don't affect key forwarding. Those tests are marked as expected failures with a reason, and each bug is reported separately.
- Re-keying inputs after array data shifts: [#213](https://github.com/editor-js/document-model/pull/213) (`internal-node-ids`), which re-keys `InputsRegistry` by node id and adds `resolveKey`. It is independent of this change — neither needs the other to land — but the List tool depends on it: this change reads `detail.key` and `inputs[].key` from the registry, and they go stale for items after an inserted or removed one. #213 switches that lookup to `resolveKey`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dom-adapters`: a new requirement for forwarding `keydown` to tools as a cancelable DOM event.
- `sdk`: a new requirement defining how `KeydownUIEvent` listeners claim a key and recognise a claimed one.
- `shortcuts-plugin`: the plugin ignores keys that are already claimed.

## Impact

- **Code**: `packages/dom-adapters/src/index.ts` (shared `ui:key-down` listener), `packages/dom-adapters/src/BlockToolAdapter/index.ts` (dispatch on the selection's input), reusing `CaretAdapter`'s selection-to-`Index` logic as extracted by [#208](https://github.com/editor-js/document-model/pull/208), new `packages/dom-adapters/src/events/` (event class, name, detail type, `HTMLElementEventMap` augmentation), exports from the package entry point; `packages/plugins/shortcuts-plugin/src/index.ts` (skip claimed keys); `packages/sdk/src/entities/EventBus/events/ui/KeydownUIEvent.ts` (JSDoc only); co-located specs.
- **E2e and CI**: a `firefox` project in `packages/editorjs/playwright.config.ts`; `.github/actions/e2e-tests/action.yml` installs Firefox and changes its browser cache key; `packages/editorjs/e2e/README.md`. The e2e job gets longer by one browser.
- **APIs**: additive. New exported event type in `@editorjs/dom-adapters`. No API changes to `@editorjs/sdk`, and no changes to `BlocksUI` or existing tools. Plugins that listen to `ui:key-down` should check `defaultPrevented`; one that doesn't keeps working, but also acts on keys a tool has claimed.
- **Docs**: `docs/input-handling.md` gains a section on tool-facing keyboard events; nothing it says today is superseded. `docs/plugins.md` ("Keyboard input") gains the rule for claimed keys. `docs/events.md` lists bus events and is unaffected, since this is a DOM event, not a bus event.
