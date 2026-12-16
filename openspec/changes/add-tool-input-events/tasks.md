## 0. Firefox in the e2e suite

- [ ] 0.1 Add a `firefox` project to `packages/editorjs/playwright.config.ts`, add `firefox` to both install commands in `.github/actions/e2e-tests/action.yml`, and add the browser list to that action's cache key: it holds only the Playwright version today, so a cache saved before this change would be restored without Firefox and the download skipped. Update the browser list in `packages/editorjs/e2e/README.md`
- [ ] 0.2 Run the existing suite in Firefox. Fix tests that assume another browser's behaviour; mark tests that fail because of an existing editor bug with `test.fail(browserName === 'firefox', '<reason>')`, as `aria.spec.ts` does for Chromium, and report each bug separately
- [ ] 0.3 Add an e2e test, run in all three browsers, asserting the native `keydown` target: the blocks holder (`target === currentTarget`) with the caret in a tool's input, and the control itself with focus on a `<button>` inside a block. If Firefox differs, stop and revisit design decision 3 before starting section 2

## 1. Event type

- [ ] 1.1 Add `packages/dom-adapters/src/events/` with `EditorKeydownEventName`, the generic `EditorInputEventDetail<E>`, `EditorKeydownEvent` (bubbling, cancelable `CustomEvent`) and the `HTMLElementEventMap` augmentation, per design decision 2
- [ ] 1.2 Export them from the `@editorjs/dom-adapters` entry point
- [ ] 1.3 Add a type-level test asserting `element.addEventListener('editorjs:keydown', e => e.detail.nativeEvent.key)` type-checks without casts

## 2. Selection routing

- [ ] 2.1 Write failing specs for resolving the document selection to `{ blockId, key, range, inputs }`: collapsed caret, selection across inputs of one block, inputs registered in a different order than they appear in the DOM (`inputs` follows the DOM, and the event goes to the input holding the selection start), selection across blocks (no result), selection outside registered inputs (no result), native event target other than the blocks holder while the selection is in an input — a plain `<button>`, a native `<input>`, and a `role="button" tabindex="0"` element inside a block, none under `contenteditable="false"` (no result)
- [ ] 2.2 Implement the resolver on top of `InputsRegistry` and the existing range-clipping helpers, reading each key from the registry when the event is dispatched; order the touched inputs by DOM position, as `CaretAdapter` does, not by registry iteration order

## 3. keydown forwarding

- [ ] 3.1 Write failing specs: on `ui:key-down` it should dispatch `editorjs:keydown` on the selection's input with `target`, `nativeEvent`, `key`, `range` and `inputs` set; cancelling it should call `preventDefault()` on the native event; not cancelling it should leave the native event untouched; no dispatch for a selection spanning blocks; no dispatch when `nativeEvent.target !== nativeEvent.currentTarget`; keys with `isComposing` `true` or `keyCode` 229 are not forwarded; a lone `Shift`/`Control`/`Alt`/`Meta` keydown is not forwarded while Shift+Tab is; auto-repeated keys are forwarded with `nativeEvent.repeat`
- [ ] 3.2 Implement a single `ui:key-down` listener registered in the `DOMAdapters` constructor that skips events whose `nativeEvent.target !== nativeEvent.currentTarget` (no holder reference, no dependency on `@editorjs/ui`) and routes to the owning block's adapter, which dispatches on the input element; remove the listener in `destroy()`
- [ ] 3.3 Write a failing spec in `packages/plugins/shortcuts-plugin`: a matching shortcut whose native event is already default-prevented invokes no handler; then return early from the `ui:key-down` listener when `nativeEvent.defaultPrevented` is `true`
- [ ] 3.4 Write a failing integration spec: with the shortcuts plugin registered for a key and a tool cancelling `editorjs:keydown` for the same key, the tool's listener runs and the shortcut handler does not
- [ ] 3.5 Write a failing Playwright e2e test in `packages/editorjs/e2e`: a test tool cancelling `editorjs:keydown` for Enter keeps the block count unchanged, one cancelling Tab keeps focus in the editor; a tool cancelling Backspace at the start of its block, and Delete at the end, leaves the block count and the text of both neighbouring blocks unchanged, while the same keys in a tool that doesn't cancel them merge the blocks (control case; needs [#208](https://github.com/editor-js/document-model/pull/208) on `main`); and with the caret left in that tool's block and keyboard focus (Tab, not a click — a click keeps focus on the holder) on a plain `<button>` inside another block, Enter activates the button and the tool receives no `editorjs:keydown`; plus a direct assertion that a key pressed with the caret in a tool's input arrives with the blocks holder as both `target` and `currentTarget` and is forwarded, so a browser that targets `keydown` differently fails visibly instead of silently stopping forwarding. Run it in the `chromium`, `webkit` and `firefox` Playwright projects with no skips (needs a real browser: jsdom does not suppress `beforeinput` after a prevented `keydown`)

## 4. Docs and validation

- [ ] 4.1 Add a "Tool-facing keyboard events" section to `docs/input-handling.md` (event name, detail, cancel semantics, routing rule including the `target === currentTarget` check and why `isContentEditable` is not used, tool-before-plugins ordering, "cancel only what you handle" guidance, composing keys not being forwarded, the mobile/IME limitation until `beforeinput` is forwarded)
- [ ] 4.2 Document the claimed-key rule for plugin developers: in the `KeydownUIEvent` JSDoc (`packages/sdk`) and in the "Keyboard input" section of `docs/plugins.md`, with a short listener example that returns early on `nativeEvent.defaultPrevented` and calls `preventDefault()` when it handles the key; say that block tools see the key first and that the bus does not enforce the rule
- [ ] 4.3 Run `yarn lint` and the tests of the touched packages
- [ ] 4.4 Run `openspec validate add-tool-input-events --type change`
