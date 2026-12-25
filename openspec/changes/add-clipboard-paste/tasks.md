## 0. Prerequisites

- [ ] 0.1 Confirm that `fix-ot-client-convergence` ([#210](https://github.com/editor-js/document-model/pull/210)), `add-data-node-operations` ([#211](https://github.com/editor-js/document-model/pull/211)) and `undo-group-by-task` ([#201](https://github.com/editor-js/document-model/pull/201)) are implemented on `main`, so the changes of one task are one undo step in core and in collaboration
- [ ] 0.2 Confirm that `merge-blocks-on-delete` ([#208](https://github.com/editor-js/document-model/pull/208)) is implemented on `main`, with `blocks.merge({ index })` returning the junction and `blocks.getTextKeys`
- [ ] 0.3 Confirm that `inline-link` checks link addresses on `main` ([#217](https://github.com/editor-js/document-model/issues/217)); this change must not ship before that

## 1. sdk: PasteUIEvent

- [ ] 1.1 Write failing tests: "should dispatch as ui:paste" and "should carry the native ClipboardEvent as detail.nativeEvent"
- [ ] 1.2 Add `PasteUIEvent`, `PasteUIEventName` and `PasteUIEventPayload` in `packages/sdk/src/entities/EventBus/events/ui/PasteUIEvent.ts`, modelled on `CopyUIEvent`, and export them from `events/ui/index.ts`
- [ ] 1.3 Run `yarn test` and `yarn lint` in `packages/sdk`

## 2. ui: paste forwarding and native inputs

- [ ] 2.1 Write failing `Blocks` tests:
  - should dispatch PasteUIEvent with the native event and not prevent default
  - should not dispatch PasteUIEvent after destroy
  - should not prevent default or dispatch BeforeInputUIEvent for beforeinput on an input element
  - should not prevent default or dispatch BeforeInputUIEvent for beforeinput on a textarea
  - should still prevent default and dispatch BeforeInputUIEvent for beforeinput in a contenteditable input
- [ ] 2.2 Add a `paste` listener in `BlocksUI.#prepareBlocksHolder`, on the same abort signal as the other holder listeners
- [ ] 2.3 Return early from the `beforeinput` listener when the target is a native input, and remove the native-input branch that read `e.data`
- [ ] 2.4 Run `yarn test` and `yarn lint` in `packages/ui`

## 3. clipboard-plugin: selection and copy

- [ ] 3.1 Write failing tests for `src/selection.ts` (paste: design D7; copy: design D11):
  - should drop the last segment for paste when it is collapsed at the start of the next block and the selection starts at the beginning of its block
  - should keep the last segment for paste when the selection starts in the middle of its block
  - should keep the last segment for paste when a block without text inputs lies before it
  - should keep a collapsed first segment for paste
  - should keep collapsed edge segments when no non-collapsed segment would remain
  - should leave out an edge block that the selection only touches for copy, wherever the selection starts
  - should classify a selection covering only a block boundary as cross-block
  - should classify caret, in-input, in-block and cross-block selections
  - should treat an index that is neither a text nor a block index as null
- [ ] 3.2 Implement the next-block rule, the classification and copy's covered blocks
- [ ] 3.3 Write failing copy tests (design D11):
  - should not preventDefault when the selection is collapsed
  - should not preventDefault when the selection has no non-collapsed segment
  - should omit id from every block entry
  - should include plugins only when the block's plugin data is non-empty
  - should omit application/x-editor-js when the selection is within one block
  - should omit application/x-editor-js when the selection only touches offset 0 of the next block
  - should write two entries for a drag over two blocks that ends at offset 0 of a third
  - should omit application/x-editor-js for a selection from the middle of a block to offset 0 of the next one
  - should include a block without text inputs that lies between the edges
  - should include a block without text inputs next to an edge block that is left out
  - should include application/x-editor-js for a BlockIndex selection
  - should include application/x-editor-js for a text selection spanning two blocks
- [ ] 3.4 Implement the copy rules in `packages/plugins/clipboard-plugin/src/index.ts`, building entries from the blocks' serialized data by index range
- [ ] 3.5 Update existing copy tests that expected `id` in the payload or `x-editor-js` for single-block selections

## 4. clipboard-plugin: reading, validating and cleaning paste content

- [ ] 4.1 Write failing tests for `src/paste/read.ts` (design D4):
  - should keep only tools announced by core:tool:loaded
  - should return blocks from a valid EditorJS payload without id and plugins
  - should fall back to plain text on invalid JSON, a missing blocks array, a V2 payload, or no usable entries
  - should return inline content for one line of text
  - should split \r\n, \r and \n into default-tool blocks via importTextContent
  - should drop lines that contain only whitespace
  - should return inline content when only one non-blank line remains
  - should return null for missing or blank text with no usable payload
  - should return null for several lines when importTextContent throws
- [ ] 4.2 Write failing tests for entry validation (design D5):
  - should drop entries with unregistered tools or non-plain-object data
  - should drop entries with a malformed text node
  - should drop entries with a key containing a dot
  - should drop entries with a key named after an Object.prototype property, at any level and in fragment data
  - should drop an entry whose check throws and keep the others
  - should drop entries without a valid text node at the tool's import key path
- [ ] 4.3 Write failing tests for fragment cleaning (design D6):
  - should drop fragments of unregistered inline tools
  - should drop fragments whose range is not integers within the value
  - should drop fragments whose data is not a plain object
  - should keep a fragment's data unchanged
- [ ] 4.4 Implement `read`, entry validation and fragment cleaning

## 5. clipboard-plugin: planning and applying

- [ ] 5.1 Write failing tests for `src/paste/plan.ts` with stubbed document facts, for a block selection and for clearing a text selection (design D8):
  - should insert after a BlockIndex selection, wrapping inline content as a default block
  - should insert at a collapsed caret without removing text
  - should remove a range in one input before inserting
  - should remove each input's range, last first, for a selection across inputs of one block
  - should plan blocks.merge with the trimmed index for inline content over a selection across blocks
  - should plan blocks.merge for inline content over a selection covering only a block boundary
  - should trim the edge blocks and delete the blocks between by index range for block content over a selection across blocks, without blocks.merge
  - should insert the blocks after the first edge block, then delete an edge block that is an empty default block
  - should keep an edge block of another tool that has no text left
- [ ] 5.2 Write failing tests for placement at the junction (design D8):
  - should insert inline text at the caret
  - should paste one block of the caret block's tool with one text node inline
  - should insert before deleting a caret block that is an empty default block
  - should insert after an empty block of another tool and keep it
  - should insert blocks after the block when the caret is at the end and later inputs are empty
  - should insert blocks before the block when the caret is at offset 0 and earlier inputs are empty
  - should split and insert after the first part when the caret is in the middle
  - should split for one block of another tool
- [ ] 5.3 Write failing tests for preconditions (design D10):
  - should return null for inline content on a BlockIndex when importTextContent throws
  - should return null when a segment's block or key does not resolve
- [ ] 5.4 Write failing tests for `src/paste/apply.ts`:
  - should insert inline content at the junction returned by blocks.merge, resolving its block id to an index
  - should unformat inherited formatting over exactly the inserted range
  - should format each kept fragment shifted by the insert offset
  - should return the inline end, or the id of the last pasted block
  - should log an error and make no further call when a call throws
- [ ] 5.5 Implement `plan` and `apply`

## 6. clipboard-plugin: paste wiring and caret

- [ ] 6.1 Write failing plugin tests:
  - should subscribe to ui:paste and core:tool:loaded
  - should not preventDefault when clipboardData is missing
  - should not preventDefault when the target is a native input
  - should not preventDefault when caretIndex is null
  - should not preventDefault when read or plan returns null
  - should preventDefault and apply the plan synchronously in the ui:paste handler
  - should remove all listeners and cancel a pending caret update on destroy
- [ ] 6.2 Write failing caret tests (design D13):
  - should place the caret after inline text in the next animation frame
  - should place the caret at the end of the last text input of the last pasted block, found by id
  - should not move the caret when the last pasted block has no text input or no longer exists
- [ ] 6.3 Collect block and inline tool facades from `core:tool:loaded`, and wire `#onPaste` and the caret update as in design D2, D3 and D13
- [ ] 6.4 Run `yarn test`, `yarn lint` and `yarn test:mutations` in `packages/plugins/clipboard-plugin`

## 7. End-to-end tests

- [ ] 7.1 Add a Playwright spec `packages/editorjs/e2e/tests/clipboard.spec.ts` that pastes through real `ClipboardEvent`s (jsdom has none), with the default bundle, where `CollaborationManager` owns undo:
  - should paste three lines into the middle of a paragraph and undo it in one step
  - should paste a copied multi-block selection twice without errors
  - should keep both edge blocks when pasting blocks over a selection from a paragraph into a header
  - should join two paragraphs when pasting a line over the boundary between them
  - should keep the clipboard when copying with nothing selected
  - should type and paste into a native input inside a block
- [ ] 7.2 Run the e2e suite in `packages/editorjs`

## 8. Docs and wrap-up

- [ ] 8.1 Update the plugin's `README.md`: payload format (no ids, non-empty `plugins` kept, blocks without text included), when `x-editor-js` is written, paste behaviour, validation of pasted data, and the fallback
- [ ] 8.2 Update `docs/events.md` (add `CopyUIEvent`, `PasteUIEvent` and `KeydownUIEvent` to the core / UI events table and the summary) and `docs/diagrams/events-catalog.mmd`
- [ ] 8.3 Add a "Paste" section to `docs/input-handling.md` (the plugin's decision to handle or skip, and the `insertFromPaste` fallback), and note in "BeforeInput delegation" that native inputs are left to the browser
- [ ] 8.4 After archiving, rewrite the `## Purpose` of `openspec/specs/clipboard-plugin/spec.md` to cover paste as well as copy
- [ ] 8.5 Comment on issue [#137](https://github.com/editor-js/document-model/issues/137) listing which requirements this change delivers (R3, R7, R14, R15, R16) and which remain
- [ ] 8.6 Check the paste flows by hand in `packages/playground`: one line, several lines, copy and paste of blocks, a selection across blocks, a block boundary, a native input, Ctrl+C with nothing selected, undo
- [ ] 8.7 Run `yarn lint` and `yarn test` from the repo root
- [ ] 8.8 Run `openspec validate add-clipboard-paste --type change` and fix any issues
