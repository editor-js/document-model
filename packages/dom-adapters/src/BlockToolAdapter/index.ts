import {
  createDataKey,
  EventAction,
  Index,
  type ModelEvents,
  TextAddedEvent,
  TextIndex,
  TextRemovedEvent
} from '@editorjs/sdk';
import type {
  BlockId,
  BeforeInputUIEvent,
  BeforeInputUIEventPayload,
  CoreConfig, EditorAPI
} from '@editorjs/sdk';
import {
  BeforeInputUIEventName, BlockToolAdapter,
  EventBus
} from '@editorjs/sdk';
import { CaretAdapter } from '../CaretAdapter/index.js';
import { FormattingAdapter } from '../FormattingAdapter/index.js';
import {
  getAbsoluteRangeOffset,
  getBoundaryPointByAbsoluteOffset,
  getClippedTextRangeForInput,
  isInputContainsOnlyEndOfSelection,
  isInputContainsOnlyStartOfSelection,
  isInputContainsWholeSelection,
  isInputInBetweenSelection
} from '../utils/index.js';
import { InputType } from './types/InputType.js';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../tokens.js';
import { InputsRegistry } from '../InputsRegistry/index.js';
import { BlockPositions } from '../BlockPositions/index.js';

/**
 * BlockToolAdapter is using inside Block tools to connect browser DOM elements to the model
 * It can handle beforeinput events and update model data
 * It can handle model's change events and update DOM
 */
@injectable()
export class DOMBlockToolAdapter extends BlockToolAdapter {
  /**
   * Name of the tool that this adapter is connected to
   */
  #toolName: string = '';

  #caretAdapter: CaretAdapter;
  #formattingAdapter: FormattingAdapter;
  #inputsRegistry: InputsRegistry;
  #blockPositions: BlockPositions;

  /**
   * Editor API instance
   */
  #api: EditorAPI;

  /**
   * BlockToolAdapter constructor
   * @param config - Editor's config
   * @param eventBus - Editor EventBus instance
   * @param caretAdapter - CaretAdapter instance
   * @param formattingAdapter - needed to render formatted text
   * @param registry - shared inputs registry
   * @param api - EditorJS API
   * @param blockPositions - resolves block indexes of model events
   */
  constructor(
    @inject(TOKENS.EditorConfig) config: Required<CoreConfig>,
    eventBus: EventBus,
    caretAdapter: CaretAdapter,
    formattingAdapter: FormattingAdapter,
    registry: InputsRegistry,
    @inject(TOKENS.EditorAPI) api: EditorAPI,
    blockPositions: BlockPositions
  ) {
    super(config, api, eventBus);

    this.#caretAdapter = caretAdapter;
    this.#formattingAdapter = formattingAdapter;
    this.#inputsRegistry = registry;
    this.#blockPositions = blockPositions;
    this.#api = api;

    /**
     * @param event - beforeinput event delegated by the UI
     * @todo Needs to be documented. If UI module is replaced and doesn't dispatch the event nothing would work
     */
    eventBus.addEventListener(
      `ui:${BeforeInputUIEventName}`,
      ((event: BeforeInputUIEvent) => this.#processDelegatedBeforeInput(event)) as EventListener,
      { signal: this.signal }
    );
  }

  /**
   * Sets tool name for the adapter
   * @todo think how to remove the name dependency
   * @param name - tool name
   */
  public setToolName(name: string): void {
    this.#toolName = name;
  }

  /**
   * Attaches or re-attaches input to the model using key.
   * Each input registered in the InputRegistry — the shared registry of all inputs in the editor
   * @param key - tools data key to attach input to
   * @param input - input element
   */
  public setInput(key: string, input: HTMLElement | undefined): void {
    if (input === undefined) {
      this.#inputsRegistry.unregister(this.blockId, key);

      return;
    }

    if (!(input instanceof HTMLElement)) {
      throw new Error('Input should be an HTML element');
    }

    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      throw new Error('Native inputs such as HTMLInput or HTMLTextArea are not supported. Please provide a non-native HTMLElement (e.g. a div with contentEditable set to \'true\')');
    }

    const existingInput = this.#attachedInputs.get(key);

    if (existingInput === input) {
      return;
    }

    const value = this.#api.text.get({
      block: this.blockId,
      key,
    });
    const fragments = this.#api.text.getFragments({
      block: this.blockId,
      key,
    });

    this.#inputsRegistry.register(this.blockId, key, input);

    this.#formattingAdapter.renderInput(input, {
      value,
      fragments,
    });
  }

  /**
   * Returns the (dataKey → element) map for this block from the shared registry.
   */
  get #attachedInputs(): Map<string, HTMLElement> {
    return this.#inputsRegistry.getBlockInputs(this.blockId) ?? new Map<string, HTMLElement>();
  }

  /**
   * @todo - move to sdk BlockToolAdapter interface if it would be used
   * Public getter for all attached inputs.
   * Can be used to loop through all inputs to find a particular input(s)
   */
  public getAttachedInputs(): Map<string, HTMLElement> {
    return this.#attachedInputs;
  }

  /**
   * @todo - move to sdk BlockToolAdapter interface if it would be used
   * Allows access to a particular input by key
   * @param key - data key of the input
   */
  public getInput(key: string): HTMLElement | undefined {
    return this.#attachedInputs.get(key);
  }

  /**
   * Check current selection and find all inputs that contain target ranges
   * @param targetRanges - ranges to find inputs for
   * @returns array of tuples containing data key and input element
   */
  #findInputsByRanges(targetRanges: StaticRange[]): [string, HTMLElement][] {
    return Array.from(this.#attachedInputs.entries()).filter(([_, input]) => {
      return targetRanges.some((range) => {
        const startContainer = range.startContainer;
        const endContainer = range.endContainer;
        const isCollapsed = range.collapsed;

        /**
         * Case 1: Input is a native input — check if it has selection or is between selected inputs
         */
        if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
          /**
           * If this input has selection, include it
           */
          if (input.selectionStart !== null && input.selectionEnd !== null) {
            return true;
          }

          /**
           * Check if this input is between the range boundaries
           */
          const startPosition = startContainer.compareDocumentPosition(input);
          const endPosition = endContainer.compareDocumentPosition(input);

          const isBetween = (
            Boolean(startPosition & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(endPosition & Node.DOCUMENT_POSITION_PRECEDING)
          );

          return isBetween;
        }

        /**
         * Case 2: Input is a contenteditable element — check if it's between start and end
         */
        if (input.isContentEditable) {
          /**
           * Case 2.1 — input contains either start  or end of selection
           */
          if (input.contains(startContainer) || input.contains(endContainer)) {
            return true;
          }

          /**
           * Case 2.2 — collapsed selection inside the input
           */
          if (isCollapsed) {
            return input.contains(startContainer);
          }

          /**
           * Case 2.3 — input is between start and end
           */
          const startPosition = startContainer.compareDocumentPosition(input);
          const endPosition = endContainer.compareDocumentPosition(input);

          const isBetween = (
            Boolean(startPosition & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(endPosition & Node.DOCUMENT_POSITION_PRECEDING)
          );

          return isBetween;
        }

        return false;
      });
    });
  }

  /**
   * Handles 'beforeinput' event delegated from the blocks host element
   * @param event - event containig necessary data
   */
  #processDelegatedBeforeInput(event: BeforeInputUIEvent): void {
    const { targetRanges } = event.detail;
    const inputs = this.#findInputsByRanges(targetRanges);

    if (inputs.length === 0) {
      return;
    }

    inputs.forEach(([dataKey, input]) => {
      this.#handleBeforeInputEvent(event.detail, input, dataKey);
    });
  }

  /**
   * Handles delete events in contenteditable element
   * @param input - input element
   * @param key - data key input is attached to
   * @param range - target range for this input
   * @param isRestoreCaretToTheEnd - by default caret is restored to the range start,
   *                                 but sometimes (e.g. when inserting paragraph)
   *                                 it should be restored to the end of the input
   */
  #handleDeleteInContentEditable(
    input: HTMLElement,
    key: string,
    range: StaticRange,
    isRestoreCaretToTheEnd: boolean = false
  ): void {
    /**
     * Middle block in a cross-input selection: remove the whole block, not the same as removeText(0, length).
     */
    if (isInputInBetweenSelection(input, range)) {
      this.#api.blocks.delete({ block: this.blockId });

      return;
    }

    /**
     * `beforeinput` exposes `StaticRange`; {@link getClippedTextRangeForInput} expects a `Range`
     * so we can call `intersectsNode` and reuse the same clipping logic as the selection pipeline.
     */
    const docRange = document.createRange();

    docRange.setStart(range.startContainer, range.startOffset);
    docRange.setEnd(range.endContainer, range.endOffset);

    const clipped = getClippedTextRangeForInput(docRange, input);

    /**
     * No overlap between the selection range and this `input`,
     * so there is no text span to delete here. Unusual in this
     * path: delete is usually for the field that owns the selection. Possible if `beforeinput` is
     * tied to one block while the range only touches another (focus / event target mismatch), or a rare
     * browser edge case.
     */
    if (clipped === null) {
      return;
    }

    const [start, end] = clipped;
    const removedText = this.#api.text.remove({
      block: this.blockId,
      key,
      start,
      end,
    });

    let newCaretIndex: number | null = null;

    if (!isRestoreCaretToTheEnd) {
      /**
       * Default mode: place the caret where the deletion started.
       * Applies when the input owns the start of the selection, or when
       * the entire selection falls inside this input (whole-selection delete).
       * Also covers the case where the input owns only the end of a cross-input
       * selection — the remaining text has shifted to `start` (= 0 for a
       * leading-edge clip), so that is the correct landing position.
       */
      newCaretIndex = start;
    } else if (isInputContainsOnlyEndOfSelection(input, range)) {
      /**
       * InsertParagraph / split mode: the caller wants the caret at the end
       * of the surviving text in the input that held the selection end.
       */
      newCaretIndex = end - removedText.length;
    }

    if (newCaretIndex !== null) {
      this.#caretAdapter.updateIndex(
        Index.text([{
          blockIndex: this.#api.blocks.getIndexById(this.blockId),
          dataKey: createDataKey(key),
          textRange: [newCaretIndex, newCaretIndex],
        }])
      );
    }
  }

  /**
   * Handles beforeinput event from user input and updates model data
   *
   * We prevent beforeinput event of any type to handle it manually via model update
   * @param payload - payload of input event
   * @param input - input element
   * @param key - data key input is attached to
   */
  #handleBeforeInputEvent(payload: BeforeInputUIEventPayload, input: HTMLElement, key: string): void {
    const { data, inputType, targetRanges } = payload;
    const range = targetRanges[0];
    const isFormattingInputType = inputType.startsWith('format');

    let start: number;

    /**
     * @todo support input merging
     */

    /**
     * In all cases (except formatting commands) we need to handle delete selected text if range is not collapsed.
     */
    if (!range.collapsed && !isFormattingInputType) {
      this.#handleDeleteInContentEditable(input, key, range);
    }

    switch (inputType as InputType) {
      case InputType.InsertReplacementText:
      case InputType.InsertFromDrop:
      case InputType.InsertFromPaste: {
        if (data !== undefined && input.contains(range.startContainer)) {
          start = getAbsoluteRangeOffset(input, range.startContainer, range.startOffset);

          this.#api.text.insert({
            text: data,
            block: this.blockId,
            key,
            start,
          });
        }
        break;
      }
      case InputType.InsertText:
      /**
       * @todo Handle composition events
       */
      case InputType.InsertCompositionText: {
        if (data !== undefined && input.contains(range.startContainer)) {
          start = getAbsoluteRangeOffset(input, range.startContainer, range.startOffset);

          this.#api.text.insert({
            text: data,
            block: this.blockId,
            key,
            start,
          });
        }
        break;
      }

      case InputType.DeleteContent:
      case InputType.DeleteContentBackward:
      case InputType.DeleteContentForward:
      case InputType.DeleteByCut:
      case InputType.DeleteByDrag:
      case InputType.DeleteHardLineBackward:
      case InputType.DeleteHardLineForward:
      case InputType.DeleteSoftLineBackward:
      case InputType.DeleteSoftLineForward:
      case InputType.DeleteEntireSoftLine:
      case InputType.DeleteWordBackward:
      case InputType.DeleteWordForward: {
        /**
         * We already handle delete above
         */
        break;
      }

      case InputType.InsertParagraph:

        /**
         * In case of cross-input selection we don't need to split the block, just remove range
         */
        if (
          (isInputContainsOnlyStartOfSelection(input, range) || isInputContainsWholeSelection(input, range))
          && payload.isCrossInputSelection === false
        ) {
          start = getAbsoluteRangeOffset(input, range.startContainer, range.startOffset);

          this.#handleSplit(key, start, start);
        }
        break;
      case InputType.InsertLineBreak:
        /**
         * @todo handle insert linebreak for content editable elements
         */
        break;
      default:
    }
  }

  /**
   * Splits the current block's data field at the specified index
   * Removes selected range if it's not collapsed
   * Sets caret to the beginning of the next block
   * @param key - data key to split
   * @param start - start index of the split
   * @param end - end index of the selected range
   */
  #handleSplit(key: string, start: number, end: number): void {
    const currentBlockIndex = this.#api.blocks.getIndexById(this.blockId);

    /**
     * Remove selected text if range is not collapsed
     * @todo Maybe move to the API
     */
    if (start !== end) {
      this.#api.text.remove({
        block: this.blockId,
        key,
        start,
        end,
      });
    }

    this.#api.blocks.split({
      block: currentBlockIndex,
      key,
      offset: start,
    });

    /**
     * Raf is needed to ensure that the new block is added so caret can be moved to it
     * @todo maybe move to the API
     */
    requestAnimationFrame(() => {
      this.#caretAdapter.updateIndex(
        Index.text([{
          blockIndex: currentBlockIndex + 1,
          dataKey: createDataKey(key),
          textRange: [0, 0],
        }])
      );
    });
  }

  /**
   * Handles model update events for contenteditable elements and updates DOM
   * @param event - model update event
   * @param input - input element
   * @param key - data key input is attached to
   */
  #handleModelUpdateForContentEditableElement(event: TextAddedEvent | TextRemovedEvent, input: HTMLElement, key: string): void {
    const { userId, action, index, data } = event.detail;
    const { textRange, blockIndex } = index;

    if (blockIndex === undefined) {
      return;
    }

    const content = this.#formattingAdapter.getInputContent(this.blockId, key);

    /**
     * The input is already removed from the model, and the event about it is on its way
     */
    if (content === undefined) {
      return;
    }

    /**
     * An input rendered from the model in this task may already contain the change, so it can't be applied on top
     */
    if (this.#formattingAdapter.isRendered(input)) {
      this.#formattingAdapter.renderInput(input, content);
    } else {
      this.#patchInput(event, input);
    }

    if (action !== EventAction.Added) {
      return;
    }

    /**
     * The caret is stored in the current model, which may be ahead of the event
     */
    const newCaretIndex = Math.min(textRange![0] + data.length, content.value.length);

    this.#caretAdapter.updateIndex(
      Index.text([{
        blockIndex: this.#api.blocks.getIndexById(this.blockId),
        dataKey: createDataKey(key),
        textRange: [newCaretIndex, newCaretIndex],
      }]),
      userId
    );
  };

  /**
   * Inserts or removes the event's text in the input
   * @param event - text event
   * @param input - input element
   */
  #patchInput(event: TextAddedEvent | TextRemovedEvent, input: HTMLElement): void {
    const { action, index, data } = event.detail;
    const [start, end] = index.textRange!;

    const range = new Range();

    range.setStart(...getBoundaryPointByAbsoluteOffset(input, start));

    switch (action) {
      case EventAction.Added:
        range.insertNode(document.createTextNode(data));

        break;
      case EventAction.Removed:
        range.setEnd(...getBoundaryPointByAbsoluteOffset(input, end));
        range.deleteContents();

        break;
    }

    input.normalize();
  }

  /**
   * Returns id of the block the event was dispatched for, even if the block has moved since
   * @param blockIndex - block index from the event
   */
  protected override getEventBlockId(blockIndex: number): BlockId | undefined {
    return this.#blockPositions.getId(blockIndex);
  }

  /**
   * Handles model update events and updates DOM
   * @param event - model update event
   */
  protected handleModelUpdate(event: ModelEvents): void {
    if (!(event instanceof TextAddedEvent) && !(event instanceof TextRemovedEvent)) {
      return;
    }

    const { textRange, dataKey } = event.detail.index;

    const input = this.#attachedInputs.get(dataKey as string);

    if (!input || textRange === undefined) {
      return;
    }

    this.#handleModelUpdateForContentEditableElement(event, input, dataKey as string);
  };
}
