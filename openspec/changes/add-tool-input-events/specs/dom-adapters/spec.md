## ADDED Requirements

### Requirement: Tool-facing keyboard events
The system SHALL forward native `keydown` events to the block tool owning the selection as a cancelable, bubbling DOM `CustomEvent` named `editorjs:keydown`, dispatched on the input element registered for the data key holding the selection start. The event's `detail` SHALL carry the native `KeyboardEvent` as `nativeEvent`, the data `key` and the `range` of the selection inside that input, and `inputs`, every input of the block the selection touches in document order with its range. Each `key` SHALL be the data key the input is registered under in `InputsRegistry` at the time the event is dispatched. The event SHALL NOT be forwarded when `nativeEvent.key` is `Shift`, `Control`, `Alt` or `Meta`, and SHALL be forwarded on every auto-repeat of a held key. The event SHALL NOT be forwarded while an IME composition is in progress, that is when `isComposing` is `true` or `keyCode` is 229, or when the native event is already default-prevented, because an earlier listener has claimed the key. The event SHALL be forwarded only when the native event's target is its current target — the blocks holder, whose `keydown` listener dispatches the `KeydownUIEvent` synchronously — meaning focus is in editable content rather than on a focusable element inside a block, and the selection lies within registered inputs of a single block. Before that is decided, and before `inputs` is built, a last segment that only touches the start of the next input SHALL be dropped: one that is collapsed at offset 0 of its input, when the selection starts at offset 0 of an input, at least one remaining segment is not collapsed, and no block without text inputs lies between that segment's block and the previous segment's. Cancelling `editorjs:keydown` SHALL call `preventDefault()` on the native `KeyboardEvent`. `editorjs:keydown` SHALL be dispatched before any plugin other than the rendering adapter receives the `KeydownUIEvent`.

#### Scenario: A tool listens on its wrapper
- **GIVEN** a block tool added an `editorjs:keydown` listener to the wrapper element containing its inputs
- **WHEN** a key is pressed while the caret is inside one of those inputs
- **THEN** the listener receives an `editorjs:keydown` event whose `target` is that input element and whose `detail` carries the native `KeyboardEvent`, the data key the input is registered under, and the caret offsets inside it

#### Scenario: A tool takes over Enter
- **GIVEN** a block tool cancels `editorjs:keydown` events whose `nativeEvent.key` is `Enter`
- **WHEN** the user presses Enter inside the tool's input
- **THEN** the native `keydown` event is default-prevented, so no `insertParagraph` input is produced and `api.blocks.split` is not called

#### Scenario: A tool takes over Backspace and Delete at a block boundary
- **GIVEN** a block tool with a text block before and after it cancels `editorjs:keydown` events whose `nativeEvent.key` is `Backspace` or `Delete`
- **WHEN** the user presses Backspace with the caret at the start of the tool's first input, or Delete with the caret at the end of its last input
- **THEN** the native `keydown` event is default-prevented, no delete input is produced, `api.blocks.merge` is not called, and the number of blocks and their content are unchanged

#### Scenario: A tool takes over Tab
- **GIVEN** a block tool cancels `editorjs:keydown` events whose `nativeEvent.key` is `Tab`
- **WHEN** the user presses Tab inside the tool's input
- **THEN** the native `keydown` event is default-prevented, focus stays in the editor, and plugin listeners for `KeydownUIEvent` receive it with `nativeEvent.defaultPrevented === true`

#### Scenario: The tool sees a key before plugins
- **GIVEN** the shortcuts plugin has a shortcut registered for a key, and a block tool cancels `editorjs:keydown` for that same key
- **WHEN** the key is pressed inside the tool's input
- **THEN** the tool's listener runs first and the shortcut handler is not invoked

#### Scenario: No listener cancels
- **GIVEN** a block tool that does not cancel `editorjs:keydown`
- **WHEN** any key is pressed inside its inputs
- **THEN** the adapter, `BlocksUI`, and plugins handle it exactly as they would without the forwarded event

#### Scenario: Selection spanning several inputs of one block
- **GIVEN** a non-collapsed selection that starts in one input of a block and ends in another input of the same block
- **WHEN** a key is pressed
- **THEN** `editorjs:keydown` is dispatched once, on the input holding the selection start, with `inputs` listing every touched input of the block and its range in document order, regardless of the order the inputs were registered in

#### Scenario: Triple-click on an input followed by another input of the block
- **GIVEN** a list block with items "One", "Two" and "Three", and a selection from offset 0 of "Two" to offset 0 of "Three", as a triple-click on "Two" produces in Chromium and WebKit
- **WHEN** a key is pressed
- **THEN** `editorjs:keydown` is dispatched on the input of "Two", and `inputs` lists only that input, with the range `[0, 3]`

#### Scenario: Triple-click on the last input of a block
- **GIVEN** the same list followed by a paragraph, and a selection from offset 0 of "Three" to offset 0 of the paragraph, as a triple-click on "Three" produces in Chromium and WebKit
- **WHEN** a key is pressed
- **THEN** `editorjs:keydown` is dispatched on the input of "Three", and `inputs` lists only that input, with the range `[0, 5]`

#### Scenario: Selection from the middle of an input to the start of the next one
- **GIVEN** a selection from offset 1 of the list item "Two" to offset 0 of "Three"
- **WHEN** a key is pressed
- **THEN** `editorjs:keydown` is dispatched on the input of "Two", and `inputs` lists "Two" with the range `[1, 3]` and "Three" with the range `[0, 0]`, so the tool can tell that the selection reaches the next item

#### Scenario: Selection spanning blocks
- **GIVEN** a selection that starts in one block and ends in another
- **WHEN** a key is pressed
- **THEN** no `editorjs:keydown` event is dispatched and the key is handled as it is today

#### Scenario: Key pressed on a button inside a block
- **GIVEN** the caret was placed in an input of block A and keyboard focus then moved to a plain `<button>` inside block B (no `contenteditable="false"`, so it inherits `isContentEditable === true`), leaving the document selection in block A
- **WHEN** the user presses Enter
- **THEN** no `editorjs:keydown` event is dispatched and the adapter leaves the native event alone, so the key goes to the button as usual

In Firefox, Enter on such a button goes to the editing host as `beforeinput` instead of activating the button, as in any `contenteditable`. A button under `contenteditable="false"` is activated in every browser.

#### Scenario: Key already claimed before it reaches the holder
- **GIVEN** the caret is inside a tool's input and an open popover handles arrow keys in the capture phase by calling `preventDefault()`
- **WHEN** the user presses ArrowDown
- **THEN** no `editorjs:keydown` event is dispatched

#### Scenario: Key pressed in a native input inside a block
- **GIVEN** a block tool renders a native `<input>` and keyboard focus is in it while the document selection is still in an input of another block
- **WHEN** the user presses Enter or Backspace
- **THEN** no `editorjs:keydown` event is dispatched and the key goes to the native input as usual

#### Scenario: Key pressed on an ARIA widget inside a block
- **GIVEN** keyboard focus is on an element with `role="button"` and `tabindex="0"` inside a block, with the document selection in an input
- **WHEN** the user presses Enter
- **THEN** no `editorjs:keydown` event is dispatched and the widget's own keydown handling runs

#### Scenario: A modifier pressed on its own
- **GIVEN** the caret is inside a tool's input
- **WHEN** the user presses Shift, Control, Alt or Meta on its own
- **THEN** no `editorjs:keydown` event is dispatched, and a following Shift+Tab is forwarded as `Tab` with `nativeEvent.shiftKey` set

#### Scenario: A held key repeats
- **GIVEN** the caret is inside a tool's input
- **WHEN** the user holds Backspace so the browser auto-repeats it
- **THEN** `editorjs:keydown` is dispatched for every repeat, with `nativeEvent.repeat` set to `true` on the repeats

#### Scenario: Keys during IME composition
- **GIVEN** an IME composition is in progress inside a tool's input
- **WHEN** `keydown` events fire with `nativeEvent.isComposing` set to `true`
- **THEN** no `editorjs:keydown` event is dispatched and the key is handled as it is today

#### Scenario: The key that commits a composition
- **GIVEN** a `keydown` whose `nativeEvent.keyCode` is 229 and whose `isComposing` is `false`, as WebKit fires for the Enter that commits a composition
- **WHEN** it fires inside a tool's input
- **THEN** no `editorjs:keydown` event is dispatched

Implemented in `src/index.ts`, `src/CaretAdapter/index.ts`, `src/BlockToolAdapter/index.ts`, `src/events/*`.
