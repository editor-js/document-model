import { isNativeInput } from '@editorjs/dom';
import {
  type Caret,
  type CaretManagerEvents,
  Index,
  TextIndex,
  createDataKey,
  createBlockId
} from '@editorjs/sdk';
import type { BlockId, CoreConfig, EditorAPI } from '@editorjs/sdk';
import {
  getAbsoluteRangeOffset,
  getBoundaryPointByAbsoluteOffset,
  getClippedTextRangeForInput,
  useSelectionChange
} from '../utils/index.js';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../tokens.js';
import { InputsRegistry } from '../InputsRegistry/index.js';
import type { InputSelection } from '../events/index.js';

/**
 * Selection that lies within the inputs of one block
 */
export interface BlockSelection {
  /**
   * Block holding the selection
   */
  blockId: BlockId;

  /**
   * Every input the selection touches, in document order. Never empty
   */
  inputs: InputSelection[];
}

/**
 * Caret adapter watches selection change and saves it to the model
 *
 * On model update, it updates the selection in the DOM
 */
@injectable()
export class CaretAdapter {
  /**
   * Editor.js DOM container
   */
  #container: HTMLElement;

  /**
   * Editor's API
   */
  #api: EditorAPI;

  /**
   * Shared inputs registry — single source of truth for (blockIndex, dataKey) → HTMLElement.
   * Both BlockToolAdapter and CaretAdapter operate on the same registry instance.
   */
  #inputsRegistry: InputsRegistry;

  /**
   * Current user's caret
   */
  #currentUserCaret: Caret;

  /**
   * Editor's config
   */
  #config: Required<CoreConfig>;

  /**
   * Releases the selection watcher subscription and the caret updates subscription on destroy
   */
  readonly #controller = new AbortController();

  /**
   * @param config - Editor's config
   * @param api - Editor's API
   * @param registry - shared inputs registry
   */
  constructor(
    @inject(TOKENS.EditorConfig) config: Required<CoreConfig>,
    @inject(TOKENS.EditorAPI) api: EditorAPI,
    registry: InputsRegistry
  ) {
    this.#config = config;
    this.#api = api;
    this.#inputsRegistry = registry;
    this.#container = config.holder;
    this.#currentUserCaret = this.#api.selection.createCaret(this.#config.userId);

    const { signal } = this.#controller;
    const { on, off } = useSelectionChange();

    on(this.#container, selection => this.#onSelectionChange(selection), this);
    signal.addEventListener('abort', () => off(this.#container));

    signal.addEventListener('abort', this.#api.selection.onCaretUpdate(event => this.#onModelCaretUpdate(event)));
  }

  /**
   * Stops watching DOM selection changes and model caret updates
   */
  public destroy(): void {
    this.#controller.abort();
  }

  /**
   * Getter for internal caret index of the user
   */
  public get userCaretIndex(): Index | null {
    return this.#currentUserCaret.index;
  }

  /**
   * Updates current user's caret index
   * @param index - new caret index
   * @param [userId] - user identifier
   */
  public updateIndex(index: Index | null, userId?: string | number): void {
    if (userId === undefined) {
      this.#currentUserCaret.update(index);

      return;
    }

    const caretToUpdate = this.#api.selection.getCaret(userId);

    if (caretToUpdate === undefined) {
      return;
    }

    caretToUpdate.update(index);
  }

  /**
   * Finds input by block index and data key.
   * Translates the numeric block index to a BlockId before querying the registry.
   * @param blockIndex - index of the block
   * @param dataKeyRaw - data key of the input
   * @returns input element or undefined if not found
   */
  public findInput(blockIndex: number, dataKeyRaw: string): HTMLElement | undefined {
    const blockId = this.#api.blocks.getIdByIndex(blockIndex);

    if (blockId === undefined) {
      return undefined;
    }

    return this.#inputsRegistry.getInput(blockId, dataKeyRaw);
  }

  /**
   * Restores a multi-block selection from a composite caret index (cross-input selection).
   * @param index - composite index
   */
  #restoreDomSelectionFromCompositeIndex(index: TextIndex): void {
    const segments = index.getTextSegments();

    if (segments.length === 0) {
      return;
    }

    const first = segments[0];
    const last = segments[segments.length - 1];

    if (
      first.textRange === undefined
      || first.dataKey === undefined
      || first.blockIndex === undefined
      || last.textRange === undefined
      || last.dataKey === undefined
      || last.blockIndex === undefined
    ) {
      return;
    }

    const startInput = this.findInput(first.blockIndex, first.dataKey.toString());
    const endInput = this.findInput(last.blockIndex, last.dataKey.toString());

    if (startInput === undefined || endInput === undefined) {
      return;
    }

    if (isNativeInput(startInput) === true || isNativeInput(endInput) === true) {
      return;
    }

    const selection = document.getSelection()!;

    const startBoundary = getBoundaryPointByAbsoluteOffset(startInput, first.textRange[0]);
    const endBoundary = getBoundaryPointByAbsoluteOffset(endInput, last.textRange[1]);

    if (selection.rangeCount > 0) {
      const current = selection.getRangeAt(0);

      if (
        current.startContainer === startBoundary[0]
        && current.startOffset === startBoundary[1]
        && current.endContainer === endBoundary[0]
        && current.endOffset === endBoundary[1]
      ) {
        return;
      }
    }

    const range = new Range();

    range.setStart(...startBoundary);
    range.setEnd(...endBoundary);

    selection.removeAllRanges();
    selection.addRange(range);
  }

  /**
   * Selection change handler
   * @param selection - new document selection
   */
  #onSelectionChange(selection: Selection | null): void {
    if (!selection || selection.rangeCount === 0) {
      this.updateIndex(null);

      return;
    }

    this.updateIndex(this.getIndexForRange(selection.getRangeAt(0)));
  }

  /**
   * Returns the model index of a DOM range without moving the caret: a text index with one segment per input
   * the range touches, ordered from the range start to its end, or null when it touches no registered input.
   * Accepts `beforeinput` target ranges (`StaticRange`) as well as selection ranges.
   * @param range - DOM range to convert
   */
  public getIndexForRange(range: AbstractRange): Index | null {
    /**
     * A live Range is needed for clipping (`intersectsNode`); `beforeinput` target ranges are `StaticRange`s
     */
    const domRange = document.createRange();

    domRange.setStart(range.startContainer, range.startOffset);
    domRange.setEnd(range.endContainer, range.endOffset);

    const segments: Index[] = [];

    for (const [blockId, dataKeyStr, input] of this.#inputsRegistry.entries()) {
      if (isNativeInput(input) === true) {
        continue;
      }

      const textRange = getClippedTextRangeForInput(domRange, input);

      if (textRange === null) {
        continue;
      }

      const blockIndex = this.#api.blocks.getIndexById(createBlockId(blockId));

      if (blockIndex === -1) {
        continue;
      }

      segments.push(Index.text([{
        blockIndex,
        dataKey: createDataKey(dataKeyStr),
        textRange,
      }]));
    }

    /**
     * {@link #inputsRegistry} iteration order follows insertion order; composite index and
     * {@link #restoreDomSelectionFromCompositeIndex} require segments ordered from selection start
     * to end (by {@link Index.blockIndex}, then DOM order of inputs within a block).
     */
    this.#sortCompositeSegmentsInDocumentOrder(segments);

    if (segments.length === 0) {
      return null;
    }

    return Index.fromCompositeSegments(segments);
  }

  /**
   * Returns the current document selection if it lies within the inputs of one block.
   * Reads the selection itself rather than the saved caret: `selectionchange` is asynchronous,
   * so the caret can lag behind a key press.
   * A selection that only touches the start of the next input, as a triple-click can, doesn't include that input
   * @returns null when nothing is selected, or an end of the selection is outside the block's inputs
   */
  public getSelectionInBlock(): BlockSelection | null {
    const selection = document.getSelection();

    if (selection === null || selection.rangeCount === 0) {
      return null;
    }

    const range = selection.getRangeAt(0);
    const index = this.getIndexForRange(range);

    if (!(index instanceof TextIndex)) {
      return null;
    }

    /**
     * The index lists only the inputs the range touches. A range that ends in a block without inputs
     * looks the same as one that ends in the last listed input, so both ends are checked
     */
    const start = index.segments[0];
    const end = index.segments[index.segments.length - 1];
    const isStartInside = this.findInput(start.blockIndex, String(start.dataKey))?.contains(range.startContainer);
    const isEndInside = this.findInput(end.blockIndex, String(end.dataKey))?.contains(range.endContainer);

    if (isStartInside !== true || isEndInside !== true) {
      return null;
    }

    const { segments } = this.dropNextInputStart(index);
    const blockId = this.#api.blocks.getIdByIndex(start.blockIndex);

    if (blockId === undefined || segments[segments.length - 1].blockIndex !== start.blockIndex) {
      return null;
    }

    return {
      blockId,
      inputs: segments.map(({ dataKey, textRange }) => ({
        key: dataKey,
        range: textRange,
      })),
    };
  }

  /**
   * Drops the last segment of a range that only touches the start of the next input, in the same block or a later one.
   * Chromium and WebKit select such a range on a triple-click, though the user sees one input selected.
   *
   * The segment is dropped when it is collapsed at offset 0 of its input, the range starts at offset 0 of an input,
   * another segment is not collapsed, and no block without text inputs lies in between: dropping the segment
   * would leave such a block behind.
   * @param index - text index of a range, as {@link getIndexForRange} returns it
   * @returns the index without the last segment, or the same index when the segment has to stay
   */
  public dropNextInputStart(index: TextIndex): TextIndex {
    const { segments } = index;
    const rest = segments.slice(0, -1);

    if (
      segments[segments.length - 1].textRange[1] !== 0
      || segments[0].textRange[0] !== 0
      || rest.every(({ textRange: [start, end] }) => start === end)
    ) {
      return index;
    }

    const lastBlockIndex = segments[segments.length - 1].blockIndex;

    for (let blockIndex = rest[rest.length - 1].blockIndex + 1; blockIndex < lastBlockIndex; blockIndex++) {
      if (this.#api.blocks.getTextKeys({ block: blockIndex }).length === 0) {
        return index;
      }
    }

    return Index.text(rest);
  }

  /**
   * Orders text index segments by model position: {@link #blocks} order can lag after moves, but
   * composite indices and DOM restore assume {@link Index.compositeSegments}[0] is the start anchor
   * block and the last segment is the end anchor block. Within one block, inputs are ordered by
   * document order via {@link Node.compareDocumentPosition} (not by data key — registration order can
   * differ from layout).
   * @param segments - mutable list of per-input segments (sorted in place)
   */
  #sortCompositeSegmentsInDocumentOrder(segments: Index[]): void {
    segments.sort((a, b) => {
      const textA = a as TextIndex;
      const textB = b as TextIndex;
      const blockA = textA.blockIndex;
      const blockB = textB.blockIndex;

      if (blockA !== blockB) {
        return (blockA ?? 0) - (blockB ?? 0);
      }

      const blockIndex = blockA ?? 0;
      const inputA
        = textA.dataKey !== undefined ? this.findInput(blockIndex, String(textA.dataKey)) : undefined;
      const inputB
        = textB.dataKey !== undefined ? this.findInput(blockIndex, String(textB.dataKey)) : undefined;

      if (inputA !== undefined && inputB !== undefined && inputA !== inputB) {
        const position = inputA.compareDocumentPosition(inputB);

        if ((position & Node.DOCUMENT_POSITION_CONTAINS) !== 0) {
          return -1;
        }

        if ((position & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
          return 1;
        }

        if ((position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
          return -1;
        }

        if ((position & Node.DOCUMENT_POSITION_PRECEDING) !== 0) {
          return 1;
        }
      }

      if (inputA !== undefined && inputB === undefined) {
        return -1;
      }

      if (inputA === undefined && inputB !== undefined) {
        return 1;
      }

      return 0;
    });
  }

  /**
   * Model updates handler
   *
   * - Finds input to set selection to by serialized index
   * - If current user's selection is different, set the one from the update
   * @param event - model update event
   */
  #onModelCaretUpdate(event: CaretManagerEvents): void {
    const { index: serializedIndex } = event.detail;

    if (serializedIndex === null) {
      return;
    }

    const index = Index.parse(serializedIndex);
    const userId = event.detail.userId;

    if (userId !== this.#currentUserCaret.userId) {
      return;
    }

    if (index instanceof TextIndex && index.isComposite) {
      this.#restoreDomSelectionFromCompositeIndex(index);

      return;
    }

    const { textRange, dataKey, blockIndex } = index as TextIndex;

    if (textRange === undefined || dataKey === undefined || blockIndex === undefined) {
      return;
    }

    const input = this.findInput(blockIndex, dataKey.toString());

    if (!input) {
      return;
    }

    if (isNativeInput(input) === true) {
      const currentStart = (input).selectionStart;
      const currentEnd = (input).selectionEnd;

      /**
       * If selection is already the same, we don't need to update it to not interrupt browser's behaviour
       */
      if (currentStart === textRange[0] && currentEnd === textRange[1]) {
        return;
      }

      (input).selectionStart = textRange[0];
      (input).selectionEnd = textRange[1];

      return;
    }

    const selection = document.getSelection()!;

    let isStartEqualsCurrent = false;
    let isEndEqualsCurrent = false;

    const start = getBoundaryPointByAbsoluteOffset(input, textRange[0]);
    const end = getBoundaryPointByAbsoluteOffset(input, textRange[1]);

    /**
     * If selection is outside of the input, it is different from the model range
     */
    if (input.contains(selection.anchorNode) && input.contains(selection.focusNode)) {
      let absoluteStartOffset = getAbsoluteRangeOffset(input, selection.anchorNode!, selection.anchorOffset);
      let absoluteEndOffset = getAbsoluteRangeOffset(input, selection.focusNode!, selection.focusOffset);

      /**
       * For right-to-left selection, we need to swap start and end offsets to compare with model range
       */
      if (absoluteStartOffset > absoluteEndOffset) {
        [absoluteStartOffset, absoluteEndOffset] = [absoluteEndOffset, absoluteStartOffset];
      }

      isStartEqualsCurrent = textRange[0] === absoluteStartOffset;
      isEndEqualsCurrent = textRange[1] === absoluteEndOffset;
    }

    /**
     * If selection is already the same, we don't need to update it to not interrupt browser's behaviour
     */
    if (isStartEqualsCurrent && isEndEqualsCurrent) {
      return;
    }

    const range = new Range();

    range.setStart(...start);
    range.setEnd(...end);

    selection.removeAllRanges();
    selection.addRange(range);
  }
}
