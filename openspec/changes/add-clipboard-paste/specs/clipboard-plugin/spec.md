## MODIFIED Requirements

### Requirement: Rich clipboard data on copy
The system SHALL provide `ClipboardPlugin`, which subscribes to the `ui:copy` event on construction and, when blocks are selected and the selection is not collapsed, populates the native clipboard event with `text/plain` and `text/html` data and prevents the native copy action.

Before deciding, the plugin SHALL leave out an edge block that the selection only touches: when `api.selection.caretIndex` is a `TextIndex`, the first block when its only segment is collapsed at the end of its input, and the last block when its only segment is collapsed at offset 0 of its input, each only if at least one non-collapsed segment remains. This SHALL apply wherever the selection starts, so that a block the user didn't select is never copied. A selection with no non-collapsed segment SHALL count as collapsed. The blocks from the first to the last block of the selection by index, less an edge block that was left out, are the covered blocks.

The plugin SHALL add an `application/x-editor-js` payload only when the selection covers whole blocks: when `caretIndex` is a `BlockIndex`, or when a `TextIndex` selection covers two or more blocks. The payload SHALL hold one entry for every covered block, including blocks without text inputs. Each entry SHALL hold the block's `name` and `data`, and its `plugins` only when the block's plugin data is non-empty; it SHALL NOT hold the block's `id`, so that pasting the payload back never inserts a block with an id the document already holds.

#### Scenario: Populating clipboard data for a selection across blocks
- **GIVEN** the selection spans two or more blocks and the native copy event exposes `clipboardData`
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin prevents the native event's default action and calls `clipboardData.setData` with the DOM selection's plain text (`text/plain`), the DOM selection's cloned range contents as HTML (`text/html`), and a JSON-serialized `{ blocks }` object (`application/x-editor-js`) built from the selected blocks

#### Scenario: Populating clipboard data for a block selection
- **GIVEN** `api.selection.caretIndex` is a `BlockIndex` and the native copy event exposes `clipboardData`
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin writes `text/plain`, `text/html` and `application/x-editor-js`, as for a selection across blocks

#### Scenario: Copying a selection inside one block
- **GIVEN** the selection lies within one block, in one input or in several inputs of that block
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin prevents the native event's default action and writes `text/plain` and `text/html` only, without `application/x-editor-js`, so that pasting it inserts the selected text rather than the whole block

#### Scenario: Copying a selection that ends at the start of the next block
- **GIVEN** the selection covers a whole paragraph and ends at offset 0 of the next block's input, so `caretIndex` has a collapsed `[0, 0]` segment in that block
- **WHEN** the `ui:copy` event fires
- **THEN** the next block is left out, the selection covers one block, and no `application/x-editor-js` is written

#### Scenario: Copying from the middle of a block to the start of the next one
- **GIVEN** the selection runs from offset 3 of a paragraph `"Hello"` to offset 0 of the next block
- **WHEN** the `ui:copy` event fires
- **THEN** the next block is left out, and only `text/plain` and `text/html` are written

#### Scenario: Copying two blocks with a drag that ends in a third
- **GIVEN** the selection covers two whole paragraphs and ends at offset 0 of a third
- **WHEN** the `ui:copy` event fires
- **THEN** the `application/x-editor-js` payload holds two entries, for the two paragraphs

#### Scenario: Copying an image between two paragraphs
- **GIVEN** the selection runs from the middle of a paragraph, over an image block with no text inputs, to the middle of the next paragraph
- **WHEN** the `ui:copy` event fires
- **THEN** the payload holds three entries: the two paragraphs and the image

#### Scenario: Copying a paragraph and the image after it
- **GIVEN** the selection covers a paragraph and the image block after it, and ends at offset 0 of the block after the image
- **WHEN** the `ui:copy` event fires
- **THEN** the payload holds two entries: the paragraph and the image

#### Scenario: Copying with a collapsed caret
- **GIVEN** the caret is collapsed in a block, so `api.selection.selectedBlocks` holds that block
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin returns without calling `preventDefault` or touching `clipboardData`, and the user's clipboard is kept

#### Scenario: Omitting ids and metadata from the EditorJS payload
- **GIVEN** blocks are selected and the `application/x-editor-js` payload is being built
- **WHEN** the plugin serializes the payload
- **THEN** the resulting JSON contains `blocks` as its only key and carries no `meta` object or version field, and no entry in `blocks` has an `id`

#### Scenario: Keeping non-empty plugin data in the payload
- **GIVEN** one block selected for copy carries plugin data, and another has an empty `plugins` object
- **WHEN** the plugin serializes the payload
- **THEN** the first block's entry has `name`, `data` and `plugins`, and the second block's entry has only `name` and `data`

#### Scenario: Falling back to native copy when no blocks are selected
- **GIVEN** `api.selection.selectedBlocks` is empty
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin returns without calling `preventDefault` or touching `clipboardData`, leaving the browser's native copy behavior intact

#### Scenario: Falling back to native copy when clipboard access is unavailable
- **GIVEN** blocks are selected but the native event's `clipboardData` is `undefined` (or `window.getSelection()` returns `null`)
- **WHEN** the `ui:copy` event fires
- **THEN** the plugin returns without calling `preventDefault`, leaving the browser's native copy behavior intact

#### Scenario: Building HTML from a multi-range selection
- **GIVEN** the DOM selection has zero or more `Range`s
- **WHEN** the plugin builds the `text/html` payload
- **THEN** it clones each range's contents into a shared `<template>` in range order and serializes the template's `innerHTML`, producing an empty string when the selection has no ranges (without allocating a template)

#### Scenario: Releasing the listeners on destroy
- **GIVEN** a `ClipboardPlugin` instance is subscribed to `ui:copy`, `ui:paste` and `core:tool:loaded`, and a caret update after a paste is pending
- **WHEN** `destroy()` is called
- **THEN** it removes all three listeners from the `EventBus` and cancels the pending caret update

Implemented in `src/index.ts`, validated by its co-located `.spec.ts`.

## ADDED Requirements

### Requirement: Reading paste content
`ClipboardPlugin` SHALL subscribe to `ui:paste` and `core:tool:loaded` on construction, keep the block tools and inline tools announced by `core:tool:loaded`, and turn the clipboard of a paste into either inline content (text with inline fragments) or a list of blocks, using only the clipboard data and the known tools.

The plugin SHALL read `application/x-editor-js` first, and SHALL keep only the entries that pass "Validating pasted blocks", each as `{ name, data }`: its `id`, `plugins` and any other keys SHALL be dropped, because a pasted block is a new block and plugin data belongs to the block it was copied from. When the payload is missing, is not valid JSON, has no `blocks` array or keeps no entry, the plugin SHALL read `text/plain` instead.

Plain text SHALL be split on `\r\n`, `\r` and `\n`, and lines containing only whitespace SHALL be dropped. One remaining line SHALL be inline content without fragments. Several remaining lines SHALL become one block of the default tool per line, with data built by the default tool's `importTextContent`; when that call throws, there SHALL be no content. `text/html` SHALL NOT be read.

#### Scenario: Collecting tools
- **GIVEN** `core:tool:loaded` has announced a block tool and an inline tool
- **WHEN** a paste is read
- **THEN** payload entries of that block tool and fragments of that inline tool can be kept, and entries and fragments of any other tool are dropped

#### Scenario: Reading an EditorJS payload
- **GIVEN** the clipboard holds an `application/x-editor-js` payload with two valid entries of registered tools, one of them with an `id` and `plugins`
- **WHEN** the paste content is read
- **THEN** it is a list of two blocks, each holding only `name` and `data`

#### Scenario: Falling back from an unusable payload to plain text
- **GIVEN** the payload is not valid JSON, has no `blocks` array (as a V2 payload doesn't), or keeps no entry, and the clipboard also holds `text/plain`
- **WHEN** the paste content is read
- **THEN** it is read from `text/plain`

#### Scenario: Reading one line of plain text
- **GIVEN** the clipboard holds no usable payload and `text/plain` is `"hello"`
- **WHEN** the paste content is read
- **THEN** it is inline content with the value `"hello"` and no fragments

#### Scenario: Reading several lines of plain text
- **GIVEN** `text/plain` is `"one\r\ntwo\n\n  \rthree"`
- **WHEN** the paste content is read
- **THEN** it is a list of three default-tool blocks, for `"one"`, `"two"` and `"three"`, each with data from the default tool's `importTextContent`

#### Scenario: Nothing usable on the clipboard
- **GIVEN** the clipboard holds no usable payload, and `text/plain` is missing or contains only whitespace
- **WHEN** the paste content is read
- **THEN** there is no content

#### Scenario: Several lines when the default tool cannot import text
- **GIVEN** `text/plain` holds several non-blank lines and the default tool's `importTextContent` throws
- **WHEN** the paste content is read
- **THEN** there is no content

### Requirement: Validating pasted blocks
The clipboard can be written by any page, so `ClipboardPlugin` SHALL treat `application/x-editor-js` as untrusted input. An entry SHALL be kept only when:
- its `name` is a string naming a registered block tool;
- its `data` is a plain object;
- no key in its `data`, at any level and inside fragments' data too, contains `.` or is the name of an `Object.prototype` property, such as `__proto__` or `constructor`;
- every text node in `data` has a string `value` and a `fragments` array;
- when the tool's `conversionConfig.import` is a key path, `data` holds a valid text node at that path.

An entry whose check throws, for example because its `data` is nested too deeply to walk, SHALL be dropped.

#### Scenario: Dropping malformed entries
- **GIVEN** the payload holds an entry of an unregistered tool, an entry whose `data` is an array, an entry with a text node whose `value` is not a string, an entry with a key containing `.`, and one valid entry
- **WHEN** the paste content is read
- **THEN** only the valid entry is kept

#### Scenario: Dropping an entry without the tool's text
- **GIVEN** the paragraph tool imports text at the key `text`, and the payload holds a paragraph entry with `data` `{}` and another with `data` `{ text: "plain string" }`
- **WHEN** the paste content is read
- **THEN** both entries are dropped

#### Scenario: Dropping entries that could reach a prototype
- **GIVEN** the payload holds an entry with a `__proto__` key in its `data`, an entry with a `constructor` key in a nested object, an entry with a `__proto__` key in a fragment's `data`, and one valid entry
- **WHEN** the paste content is read
- **THEN** only the valid entry is kept, and `Object.prototype` is unchanged

#### Scenario: Dropping an entry that can't be checked
- **GIVEN** the payload holds a valid entry and an entry whose check throws
- **WHEN** the paste content is read
- **THEN** only the valid entry is kept, and the error doesn't reach the `ui:paste` handler

### Requirement: Cleaning pasted formatting
`ClipboardPlugin` SHALL keep a fragment of a pasted text node only when its `tool` names a registered inline tool, its `range` is two integers with `0 <= start < end <= value.length`, and its `data`, if present, is a plain object. The plugin SHALL NOT interpret the values inside a fragment's `data`, such as a link's address: checking them belongs to the inline tool. Text whose fragments are dropped SHALL be kept, unformatted.

#### Scenario: Dropping fragments of unknown tools and bad ranges
- **GIVEN** a pasted text node `"hello"` with a `bold` fragment `[0, 2]`, a fragment of an unregistered tool, and a `bold` fragment `[3, 9]`
- **WHEN** the paste content is read
- **THEN** only the `bold` fragment `[0, 2]` is kept, and the value is still `"hello"`

#### Scenario: Leaving a tool's own data to the tool
- **GIVEN** a pasted text node with a fragment of a registered inline tool, a valid range, and `data` with a link address of any scheme
- **WHEN** the paste content is read
- **THEN** the fragment is kept with its `data` unchanged, and checking the address is left to the inline tool

### Requirement: Placing pasted content
When the paste has content, `ClipboardPlugin` SHALL check every precondition of the paste before it calls `preventDefault()`: that each block and key it will use resolves, and that the default tool can import text where inline content must become a block. It SHALL then make its calls synchronously within the `ui:paste` handler, computing the values that only exist after earlier calls (the junction returned by `blocks.merge`, the formatting inherited by inserted text, the id of the last pasted block) as it goes. It SHALL NOT change the document through anything but `EditorAPI`.

When `caretIndex` is a `BlockIndex`, the content SHALL be inserted as blocks after that block, inline content as one default-tool block, and nothing else in this requirement SHALL apply.

Otherwise the plugin SHALL apply the next-block rule that typing over a selection uses: the last segment is dropped when it is collapsed at offset 0 of the first text input of its block, the selection starts at offset 0 of the first text input of its block, at least one remaining segment is not collapsed, and no block without text inputs lies between that segment's block and the one before it. It SHALL then remove a non-collapsed selection:
- a range in one input with `text.remove`;
- a range across several inputs of one block with `text.remove` for each input, the last first;
- a range across blocks, including one covering only a block boundary, when the content is inline, with `blocks.merge({ index })` given the trimmed range, inserting the content inline at the junction it returns;
- a range across blocks, when the content is blocks, by removing the selected text of the two edge blocks, deleting every block between them by index range, inserting the blocks after the first edge block, and then deleting an edge block that is an empty default block. The edge blocks SHALL NOT be joined.

An empty default block is a block of the default tool whose text inputs are all empty. A block of any other tool SHALL NOT be removed for having no text, because it can hold other content, such as an image with an empty caption.

For a caret, or a selection in one block, content SHALL be inserted inline when it is inline content, or when it is one block of the caret block's tool whose data holds exactly one text node. Otherwise the blocks SHALL be inserted with `blocks.insertMany`:
- in place of the caret block, when it is an empty default block, inserting before deleting it;
- otherwise after the caret block, when the caret is at the end of its input and every later text input of the block is empty;
- otherwise before the caret block, when the caret is at offset 0 and every earlier text input of the block is empty;
- otherwise, after a `blocks.split` at the caret.

The block the caret is in SHALL NOT be merged into another block, and SHALL be removed only when it is an empty default block.

#### Scenario: Pasting one line into the middle of a paragraph
- **GIVEN** the caret is at offset 3 of a paragraph `"Hello"` and the paste content is the inline value `"XY"`
- **WHEN** the paste is handled
- **THEN** the paragraph reads `"HelXYlo"` and no block is added

#### Scenario: Replacing the selected text
- **GIVEN** offsets 1 to 4 of a paragraph `"Hello"` are selected and the paste content is the inline value `"X"`
- **WHEN** the paste is handled
- **THEN** the paragraph reads `"HXo"`

#### Scenario: Replacing a selection across inputs of one block
- **GIVEN** a block with inputs `"Title"` and `"Body"`, selected from offset 2 of the first to offset 2 of the second, and the paste content is the inline value `"X"`
- **WHEN** the paste is handled
- **THEN** the inputs read `"TiX"` and `"dy"`

#### Scenario: Pasting inline content over a selection across blocks
- **GIVEN** the selection starts in one block and ends in a later one, and the paste content is inline
- **WHEN** the paste is handled
- **THEN** the plugin calls `blocks.merge({ index })` with the trimmed selection, and inserts the content at the junction it returns

#### Scenario: Pasting inline content over a block boundary
- **GIVEN** paragraphs `"Hello"` and `"World"`, with a selection from the end of the first to the start of the second, and the paste content is the inline value `"XY"`
- **WHEN** the paste is handled
- **THEN** the document holds one paragraph `"HelloXYWorld"`

#### Scenario: Pasting blocks over a selection across blocks
- **GIVEN** a paragraph `"Hello"` and a header `"World"`, selected from offset 3 of the paragraph to offset 3 of the header, and the paste content is two blocks
- **WHEN** the paste is handled
- **THEN** the document holds the paragraph `"Hel"`, the two pasted blocks, and the header `"ld"`, and `blocks.merge` is not called

#### Scenario: Pasting blocks over a selection that includes an image
- **GIVEN** a selection from the middle of a paragraph, over an image block, to the middle of the next paragraph, and the paste content is blocks
- **WHEN** the paste is handled
- **THEN** the image block is deleted, and the pasted blocks go between the trimmed paragraphs

#### Scenario: A selection across blocks that empties a default edge block
- **GIVEN** the default tool is the paragraph, the selection starts at offset 0 of a paragraph and ends in a later block, and the paste content is blocks
- **WHEN** the paste is handled
- **THEN** the paragraph, left with no text, is deleted, and the pasted blocks take its place

#### Scenario: A selection across blocks that empties an edge block of another tool
- **GIVEN** the selection starts in a paragraph and ends at the end of an image's caption, its only text input, and the paste content is blocks
- **WHEN** the paste is handled
- **THEN** the caption is emptied, the image block stays, and the pasted blocks go between the paragraph and the image

#### Scenario: Pasting blocks over a whole paragraph selected by triple-click
- **GIVEN** the default tool is the paragraph, and a paragraph is selected from offset 0 to its end, the selection ending at offset 0 of the next block, and the paste content is blocks
- **WHEN** the paste is handled
- **THEN** the trailing segment is dropped, the paragraph's text is removed, the empty paragraph is replaced by the pasted blocks, and the next block is unchanged

#### Scenario: Pasting inline content from the middle of a block to the start of the next one
- **GIVEN** paragraphs `"Hello"` and `"World"`, with a selection from offset 3 of the first to offset 0 of the second, and the paste content is the inline value `"X"`
- **WHEN** the paste is handled
- **THEN** the document holds one paragraph `"HelXWorld"`, as typing `"X"` over the selection would give

#### Scenario: Pasting one block of the same tool inline
- **GIVEN** the caret is in a paragraph and the paste content is one paragraph block
- **WHEN** the paste is handled
- **THEN** its text is inserted at the caret and no block is added

#### Scenario: Replacing an empty default block
- **GIVEN** the default tool is the paragraph, the caret is in an empty paragraph, and the paste content is a list of blocks
- **WHEN** the paste is handled
- **THEN** the pasted blocks are inserted after it and the empty block is then removed

#### Scenario: Keeping an empty block of another tool
- **GIVEN** the caret is in an empty header, or in the empty caption of an image, and the paste content is a list of blocks
- **WHEN** the paste is handled
- **THEN** the pasted blocks are inserted after the block, and the block stays

#### Scenario: Pasting blocks at the start of a block
- **GIVEN** the caret is at offset 0 of the first text input of a non-empty block at index `b`
- **WHEN** a list of blocks is pasted
- **THEN** the blocks are inserted at index `b`, and the block that held the caret follows them unchanged

#### Scenario: Pasting blocks at the end of a block
- **GIVEN** the caret is at the end of the last text input of a non-empty block at index `b`
- **WHEN** a list of blocks is pasted
- **THEN** the blocks are inserted at index `b + 1`, and the block that held the caret is unchanged

#### Scenario: Pasting blocks at the end of an input followed by empty inputs
- **GIVEN** the caret is at the end of a block's first input, and its only other input is empty
- **WHEN** a list of blocks is pasted
- **THEN** the blocks are inserted after the block, and `blocks.split` is not called

#### Scenario: Pasting blocks into the middle of a block
- **GIVEN** the caret is in the middle of a text input of a block at index `b`
- **WHEN** a list of blocks is pasted
- **THEN** the block is split at the caret with `blocks.split`, and the blocks are inserted at index `b + 1`, before the second part

#### Scenario: Pasting a block of another tool into a header
- **GIVEN** the caret is in the middle of a header, a tool without `canBeSplit`, and the paste content is one paragraph block
- **WHEN** the paste is handled
- **THEN** the header is split at the caret, its second part becomes a default-tool block as Enter would make it, and the paragraph is inserted between them

#### Scenario: Pasting with a block selected
- **GIVEN** `caretIndex` is a `BlockIndex` for block `b`
- **WHEN** content is pasted
- **THEN** it is inserted as blocks at index `b + 1`; inline content becomes one default-tool block

### Requirement: Pasted text keeps only its own formatting
After inserting inline content of `n` characters at offset `o`, `ClipboardPlugin` SHALL remove, with `text.unformat` over exactly `[o, o + n)`, every inline tool that `text.getFragments` reports on that range, and SHALL then apply each kept fragment of the content with `text.format`, shifted by `o`. Pasted text SHALL therefore carry its own formatting and none taken from the text around the caret.

#### Scenario: Pasting plain text into bold text
- **GIVEN** the caret is inside a bold run and the inline value `"XY"` is pasted
- **WHEN** the paste is handled
- **THEN** `"XY"` is not bold, and the bold text around it is unchanged

#### Scenario: Pasting formatted text
- **GIVEN** the caret is at offset 2 of a plain paragraph and the paste content is one paragraph block `"abc"` with an italic fragment `[0, 1]`
- **WHEN** the paste is handled
- **THEN** offsets `[2, 3)` are italic and offsets `[3, 5)` are not

### Requirement: Caret after a paste
After placing the content, `ClipboardPlugin` SHALL move the current user's caret, with `api.selection.getCaret()?.update(...)`, to the end of the pasted content in a `requestAnimationFrame` callback, so that the inputs of inserted blocks rendered synchronously are attached first. For inline content the end SHALL be the insert offset plus the length of the inserted text. For blocks it SHALL be the end of the last text input, as `blocks.getTextKeys` lists them, of the last pasted block, found by its id when the callback runs. When that block no longer exists or has no text input, the caret SHALL NOT be moved.

#### Scenario: Caret after an inline paste
- **GIVEN** the inline value `"XY"` is pasted at offset 3
- **WHEN** the next animation frame runs
- **THEN** the caret is at offset 5 of the same input

#### Scenario: Caret after pasting blocks
- **GIVEN** a list of blocks is pasted, the last one's last text input holds `"end"`, and a block is added above it before the next frame
- **WHEN** the next animation frame runs
- **THEN** the caret is at offset 3 of that input, in the block's current position

#### Scenario: Last pasted block without text
- **GIVEN** the last pasted block has no text input
- **WHEN** the next animation frame runs
- **THEN** the caret is not moved

### Requirement: One undo step per paste
All document changes of one handled paste SHALL be made synchronously within the `ui:paste` handler, so that the undo manager, which records the local changes of one browser task as one step, undoes the whole paste at once.

#### Scenario: Undoing a multi-line paste into a paragraph
- **GIVEN** a three-line plain text is pasted into the middle of a paragraph without formatting
- **WHEN** the user undoes once
- **THEN** the document is as it was before the paste

### Requirement: Native paste fallback
`ClipboardPlugin` SHALL leave a paste to the browser, without calling `preventDefault()` and without changing the document, when the native event has no `clipboardData`, when its target is a native input (`<input>` or `<textarea>`), when `api.selection.caretIndex` is `null` or neither a `TextIndex` nor a `BlockIndex`, when the clipboard has no content it can read, or when a precondition of the paste fails. The editor's existing `insertFromPaste` handling, or the browser itself, then applies. An unexpected error while applying a paste SHALL be logged and SHALL stop the remaining calls.

#### Scenario: No clipboard data
- **GIVEN** the native paste event's `clipboardData` is `null`
- **WHEN** the `ui:paste` event fires
- **THEN** the plugin does not call `preventDefault()` and makes no `EditorAPI` call

#### Scenario: Pasting into a native input
- **GIVEN** the paste event's target is an `<input>` inside a block
- **WHEN** the `ui:paste` event fires
- **THEN** the plugin does not call `preventDefault()` and makes no `EditorAPI` call

#### Scenario: Nothing readable on the clipboard
- **GIVEN** the clipboard holds only files, or only whitespace as text
- **WHEN** the `ui:paste` event fires
- **THEN** the plugin does not call `preventDefault()` and makes no `EditorAPI` call

#### Scenario: Inline content on a selected block without text import
- **GIVEN** `caretIndex` is a `BlockIndex`, the content is inline, and the default tool's `importTextContent` throws
- **WHEN** the `ui:paste` event fires
- **THEN** the plugin does not call `preventDefault()` and makes no `EditorAPI` call

#### Scenario: An error while applying a paste
- **GIVEN** an `EditorAPI` call throws partway through applying a paste
- **WHEN** the paste is handled
- **THEN** the error is logged, no further call is made, and the changes already made stay
