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
  CoreConfig,
  DropTarget,
  EditorAPI,
  MergeResult
} from '@editorjs/sdk';
import {
  BeforeInputUIEventName, BlockToolAdapter,
  EventBus
} from '@editorjs/sdk';
import { CaretAdapter } from '../CaretAdapter/index.js';
import { FormattingAdapter } from '../FormattingAdapter/index.js';
import {
  getAbsoluteRangeOffset,
  getBoundaryPointByAbsoluteOffset
} from '../utils/index.js';
import { InputType } from './types/InputType.js';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../tokens.js';
import { InputsRegistry } from '../InputsRegistry/index.js';
import { EditorKeydownEvent } from '../events/index.js';
import type { InputSelection } from '../events/index.js';

/**
 * A segment of a text index
 */
type TextSegment = TextIndex['segments'][number];

/**
 * Block index, data key and offset of a position in a text input
 */
type TextPosition = [TextSegment['blockIndex'], TextSegment['dataKey'], number];

/**
 * Which block's adapter acts on a beforeinput event, and on what
 */
interface ResolvedBeforeInput {
  /** Id of the block whose adapter acts */
  actor: BlockId;
  /** Caret position in the acting block, for a backward/forward delete with a collapsed selection */
  caret?: {
    /** Data key of the input holding the caret */
    key: string;
    /** Caret offset in the input */
    offset: number;
  };
  /** Target range segments to act on, starting in the acting block */
  segments: TextSegment[];
}

/**
 * Beforeinput events already resolved by the first adapter that received them
 */
const resolvedBeforeInputs = new WeakMap<Event, ResolvedBeforeInput | null>();

/**
 * Delete types that remove content before a collapsed caret
 */
const BACKWARD_DELETE_TYPES: ReadonlySet<InputType> = new Set([
  InputType.DeleteContentBackward,
  InputType.DeleteWordBackward,
  InputType.DeleteSoftLineBackward,
  InputType.DeleteHardLineBackward,
]);

/**
 * Delete types that remove content after a collapsed caret
 */
const FORWARD_DELETE_TYPES: ReadonlySet<InputType> = new Set([
  InputType.DeleteContentForward,
  InputType.DeleteWordForward,
  InputType.DeleteSoftLineForward,
  InputType.DeleteHardLineForward,
]);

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
   */
  constructor(
    @inject(TOKENS.EditorConfig) config: Required<CoreConfig>,
    eventBus: EventBus,
    caretAdapter: CaretAdapter,
    formattingAdapter: FormattingAdapter,
    registry: InputsRegistry,
    @inject(TOKENS.EditorAPI) api: EditorAPI
  ) {
    super(config, api, eventBus);

    this.#caretAdapter = caretAdapter;
    this.#formattingAdapter = formattingAdapter;
    this.#inputsRegistry = registry;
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

    input.textContent = value;

    fragments.forEach((fragment) => {
      this.#formattingAdapter.formatElementContent(input, fragment);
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
   * Forwards a native keydown to the block tool as an `editorjs:keydown` event on the input holding
   * the start of the selection. If the tool cancels it, the native event is cancelled too
   * @param nativeEvent - native keydown
   * @param inputs - inputs of this block the selection touches, in document order
   */
  public forwardKeydown(nativeEvent: KeyboardEvent, inputs: InputSelection[]): void {
    const [{ key, range }] = inputs;
    const isAllowed = this.getInput(key as string)?.dispatchEvent(new EditorKeydownEvent({
      nativeEvent,
      key,
      range,
      inputs,
    }));

    if (isAllowed === false) {
      nativeEvent.preventDefault();
    }
  }

  /**
   * Handles 'beforeinput' event delegated from the blocks host element.
   *
   * Every block adapter receives the event; exactly one acts on it:
   * - for a backward/forward delete with a collapsed DOM selection, the adapter whose input holds the caret;
   * - otherwise, the adapter whose block holds the start of the target range.
   *
   * The first adapter to receive the event decides which one, before any of them changes the document:
   * the target range and the selection may point at replaced DOM nodes by the time later adapters see it.
   * @param event - event containing necessary data
   */
  #processDelegatedBeforeInput(event: BeforeInputUIEvent): void {
    const payload = event.detail;
    const inputType = payload.inputType as InputType;

    if (inputType.startsWith('format')) {
      return;
    }

    let resolved = resolvedBeforeInputs.get(event);

    if (resolved === undefined) {
      resolved = this.#resolveBeforeInput(payload);
      resolvedBeforeInputs.set(event, resolved);
    }

    if (resolved === null || resolved.actor !== this.blockId) {
      return;
    }

    if (resolved.caret !== undefined && this.#handleBoundaryDelete(inputType, resolved.caret.key, resolved.caret.offset)) {
      return;
    }

    if (resolved.segments.length === 0) {
      return;
    }

    if (payload.drop !== undefined) {
      this.#handleMove(payload.drop, resolved.segments);

      return;
    }

    this.#handleRange(payload, resolved.segments);
  }

  /**
   * Decides which block's adapter acts on a beforeinput event, and on what
   * @param payload - beforeinput payload
   * @returns the acting block with the caret or range it acts on, or null when no adapter should act
   */
  #resolveBeforeInput(payload: BeforeInputUIEventPayload): ResolvedBeforeInput | null {
    const inputType = payload.inputType as InputType;
    const range = payload.targetRanges[0] as StaticRange | undefined;
    const index = range === undefined ? null : this.#caretAdapter.getIndexForRange(range);
    const segments: TextSegment[] = index instanceof TextIndex ? [...index.segments] : [];

    if (BACKWARD_DELETE_TYPES.has(inputType) || FORWARD_DELETE_TYPES.has(inputType)) {
      const caret = this.#findCollapsedDomCaret();

      if (caret !== undefined) {
        const caretBlockIndex = this.#api.blocks.getIndexById(caret.block);

        /**
         * Not treated as crossing blocks: if the caret is not at an edge, only its own input's part of the range is used
         */
        return {
          actor: caret.block,
          caret: {
            key: caret.key,
            offset: caret.offset,
          },
          segments: segments.filter(segment => segment.blockIndex === caretBlockIndex && segment.dataKey === caret.key),
        };
      }
    }

    const trimmed = this.#dropNextBlockStart(segments);

    if (trimmed.length === 0) {
      return null;
    }

    const actor = this.#api.blocks.getIdByIndex(trimmed[0].blockIndex);

    if (actor === undefined) {
      return null;
    }

    return {
      actor,
      segments: trimmed,
    };
  }

  /**
   * Removes the content of a target range and performs the input type's usual action where it started.
   * A range across blocks is removed with one `merge`; a range within this block is removed input by input.
   * @param payload - beforeinput payload
   * @param segments - target range segments, starting in this block
   */
  #handleRange(payload: BeforeInputUIEventPayload, segments: TextSegment[]): void {
    const [first] = segments;
    const isCrossBlock = segments.some(segment => segment.blockIndex !== first.blockIndex);
    const isCollapsed = segments.every(segment => segment.textRange[0] === segment.textRange[1]);

    let junction: MergeResult;

    if (isCrossBlock) {
      junction = this.#api.blocks.merge({ index: Index.text(segments) });
    } else {
      this.#removeWithinBlock(segments);

      junction = {
        block: this.blockId,
        key: first.dataKey as string,
        offset: first.textRange[0],
      };
    }

    if (!isCollapsed) {
      this.#setCaret(junction);
    }

    this.#performFollowUp(payload, junction);
  }

  /**
   * Moves the dragged text to where it was dropped. The text is inserted before the dragged range is removed,
   * unless it was dropped into the block that a merge removes: then it is inserted into the merged block.
   * Does nothing when the drop point is not in a text input or lies inside the dragged range.
   * @param drop - drop point and the dragged text
   * @param segments - dragged range segments, starting in this block
   */
  #handleMove(drop: DropTarget, segments: TextSegment[]): void {
    const index = this.#caretAdapter.getIndexForRange(drop.range);

    if (!(index instanceof TextIndex)) {
      return;
    }

    const [{ blockIndex, dataKey, textRange: [offset] }] = index.segments;
    const first = segments[0];
    const last = segments[segments.length - 1];
    const block = this.#api.blocks.getIdByIndex(blockIndex)!;
    const isBefore = this.#comparePositions([blockIndex, dataKey, offset], [first.blockIndex, first.dataKey, first.textRange[0]]) <= 0;
    const isAfter = this.#comparePositions([blockIndex, dataKey, offset], [last.blockIndex, last.dataKey, last.textRange[1]]) >= 0;

    if (!isBefore && !isAfter) {
      return;
    }

    const isInEndBlock = first.blockIndex !== last.blockIndex && blockIndex === last.blockIndex;
    const isEndBlockKept = isInEndBlock && this.#api.blocks.getTextKeys({ block }).length > 1;

    if (isInEndBlock && !isEndBlockKept) {
      this.#mergeAndInsert(segments, drop.data, offset - last.textRange[1]);

      return;
    }

    this.#api.text.insert({
      text: drop.data,
      block,
      key: dataKey as string,
      start: offset,
    });

    const length = drop.data.length;
    const isInInputOf = (segment: TextSegment): boolean => segment.blockIndex === blockIndex && segment.dataKey === dataKey;
    const [lastStart, lastEnd] = last.textRange;
    const caret: MergeResult = {
      block,
      key: dataKey as string,
      offset: offset + length - (!isBefore && isInInputOf(last) ? lastEnd - lastStart : 0),
    };
    const shifted = segments.map(segment => isBefore && isInInputOf(segment)
      ? {
          ...segment,
          textRange: [segment.textRange[0] + length, segment.textRange[1] + length] as TextSegment['textRange'],
        }
      : segment);

    if (first.blockIndex === last.blockIndex) {
      this.#removeWithinBlock(shifted);
      this.#setCaret(caret);

      return;
    }

    /**
     * A merge keeps only what the end block's tool exports. With several inputs, that may not be the one
     * the text was dropped into, so the blocks are kept apart rather than losing the text
     */
    if (isEndBlockKept) {
      this.#api.blocks.removeRange({ index: Index.text(shifted) });
    } else {
      this.#api.blocks.merge({ index: Index.text(shifted) });
    }

    this.#setCaret(caret);
  }

  /**
   * Removes a range across blocks with a merge, then inserts text into what the merge kept of the end block.
   * The text is not inserted before the merge, because the end block's tool may not export it
   * @param segments - segments of the range to remove
   * @param text - text to insert
   * @param distance - how far after the end of the range to insert the text
   */
  #mergeAndInsert(segments: TextSegment[], text: string, distance: number): void {
    const { block, key, offset } = this.#api.blocks.merge({ index: Index.text(segments) });
    /**
     * An export function may return a shorter text than the input had
     */
    const start = Math.min(offset + distance, this.#api.text.get({
      block,
      key,
    }).length);

    this.#api.text.insert({
      text,
      block,
      key,
      start,
    });
    this.#setCaret({
      block,
      key,
      offset: start + text.length,
    });
  }

  /**
   * Compares two text positions by their order in the document
   * @param a - block index, data key and offset of the first position
   * @param b - block index, data key and offset of the second position
   * @returns a negative number when `a` is before `b`, a positive one when it is after, 0 when they are the same
   */
  #comparePositions(a: TextPosition, b: TextPosition): number {
    if (a[0] !== b[0]) {
      return a[0] - b[0];
    }

    if (a[1] !== b[1]) {
      const keys = this.#api.blocks.getTextKeys({ block: a[0] });

      return keys.indexOf(a[1] as string) - keys.indexOf(b[1] as string);
    }

    return a[2] - b[2];
  }

  /**
   * Removes the text of a range within this block, input by input
   * @param segments - range segments, all in this block
   */
  #removeWithinBlock(segments: TextSegment[]): void {
    segments.forEach(({ dataKey, textRange: [start, end] }) => {
      if (end > start) {
        this.#api.text.remove({
          block: this.blockId,
          key: dataKey as string,
          start,
          end,
        });
      }
    });
  }

  /**
   * Performs an input type's usual action at a position, after the selected content was removed
   * @param payload - beforeinput payload
   * @param position - where the removed range started; may be in another block than this adapter's
   */
  #performFollowUp(payload: BeforeInputUIEventPayload, position: MergeResult): void {
    const { data, inputType } = payload;

    switch (inputType as InputType) {
      case InputType.InsertText:
      /**
       * @todo Handle composition events
       */
      case InputType.InsertCompositionText:
      case InputType.InsertReplacementText:
      case InputType.InsertFromDrop:
      case InputType.InsertFromPaste: {
        if (typeof data === 'string' && data.length > 0) {
          this.#api.text.insert({
            text: data,
            block: position.block,
            key: position.key,
            start: position.offset,
          });
        }
        break;
      }

      case InputType.InsertParagraph:
        this.#handleSplit(position);
        break;

      default:
        /**
         * Delete types have nothing to do after the removal
         * @todo handle insert linebreak for content editable elements
         */
    }
  }

  /**
   * Returns where a collapsed DOM selection is, if it is in a registered input
   * @returns block id, input key and offset of the caret, or undefined if the selection is not collapsed in an input
   */
  #findCollapsedDomCaret(): (MergeResult & { block: BlockId }) | undefined {
    const selection = document.getSelection();

    if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed || selection.anchorNode === null) {
      return undefined;
    }

    const node = selection.anchorNode;

    for (const [block, key, input] of this.#inputsRegistry.entries()) {
      if (input.contains(node)) {
        return {
          block,
          key,
          offset: getAbsoluteRangeOffset(input, node, selection.anchorOffset),
        };
      }
    }

    return undefined;
  }

  /**
   * Handles a backward/forward delete with a collapsed caret at an edge of this block's input.
   * Between inputs of this block, moves the caret; at the block edge, merges with the neighbour,
   * or removes a neighbour without text inputs.
   * @param inputType - backward or forward delete type
   * @param key - input holding the caret
   * @param offset - caret offset in the input
   * @returns true if the caret was at an edge and the event is handled
   */
  #handleBoundaryDelete(inputType: InputType, key: string, offset: number): boolean {
    const isBackward = BACKWARD_DELETE_TYPES.has(inputType);
    const keys = this.#api.blocks.getTextKeys({ block: this.blockId });
    const position = keys.indexOf(key);

    if (isBackward
      ? offset !== 0
      : offset !== this.#api.text.get({
        block: this.blockId,
        key,
      }).length) {
      return false;
    }

    const neighbourKey = keys[isBackward ? position - 1 : position + 1] as string | undefined;

    if (position !== -1 && neighbourKey !== undefined) {
      this.#setCaret({
        block: this.blockId,
        key: neighbourKey,
        offset: isBackward
          ? this.#api.text.get({
            block: this.blockId,
            key: neighbourKey,
          }).length
          : 0,
      });

      return true;
    }

    const blockIndex = this.#api.blocks.getIndexById(this.blockId);
    const neighbourIndex = isBackward ? blockIndex - 1 : blockIndex + 1;

    if (neighbourIndex < 0 || neighbourIndex >= this.#api.blocks.getBlocksCount()) {
      return true;
    }

    const neighbourId = this.#api.blocks.getIdByIndex(neighbourIndex)!;

    if (this.#api.blocks.getTextKeys({ block: neighbourId }).length === 0) {
      this.#api.blocks.delete({ block: neighbourId });
      this.#setCaret({
        block: this.blockId,
        key,
        offset,
      });

      return true;
    }

    this.#setCaret(this.#api.blocks.merge({ block: isBackward ? this.blockId : neighbourId }));

    return true;
  }

  /**
   * Drops a last segment that only touches the start of the next block, as a triple-click selection does:
   * one collapsed at offset 0 of its block's first text input, when the range starts at offset 0 of its block's
   * first text input, another segment is not collapsed, and no block without text inputs lies in between
   * @param segments - target range segments
   */
  #dropNextBlockStart(segments: TextSegment[]): TextSegment[] {
    if (segments.length === 0) {
      return segments;
    }

    const first = segments[0];
    const last = segments[segments.length - 1];
    const previous = segments[segments.length - 2];
    const rest = segments.slice(0, -1);
    const firstKeyOf = (blockIndex: number): string | undefined => this.#api.blocks.getTextKeys({ block: blockIndex })[0];

    if (
      last.textRange[1] !== 0
      || firstKeyOf(last.blockIndex) !== last.dataKey
      || first.textRange[0] !== 0
      || firstKeyOf(first.blockIndex) !== first.dataKey
      || rest.every(segment => segment.textRange[0] === segment.textRange[1])
    ) {
      return segments;
    }

    for (let blockIndex = previous.blockIndex + 1; blockIndex < last.blockIndex; blockIndex++) {
      if (this.#api.blocks.getTextKeys({ block: blockIndex }).length === 0) {
        return segments;
      }
    }

    return rest;
  }

  /**
   * Places the current user's caret at a position
   * @param position - block id, data key and offset
   */
  #setCaret(position: MergeResult): void {
    this.#caretAdapter.updateIndex(
      Index.text([
        {
          blockIndex: this.#api.blocks.getIndexById(position.block),
          dataKey: createDataKey(position.key),
          textRange: [position.offset, position.offset],
        },
      ])
    );
  }

  /**
   * Splits a block at a position and moves the caret to the beginning of the new block
   * @param position - block id, data key and offset to split at
   */
  #handleSplit(position: MergeResult): void {
    const blockIndex = this.#api.blocks.getIndexById(position.block);

    this.#api.blocks.split({
      block: position.block,
      key: position.key,
      offset: position.offset,
    });

    /**
     * Raf is needed to ensure that the new block is added so caret can be moved to it
     * @todo maybe move to the API
     */
    requestAnimationFrame(() => {
      if (blockIndex + 1 >= this.#api.blocks.getBlocksCount()) {
        return;
      }

      /**
       * The new block may be of another tool, or have its inputs renumbered, so the key that was split may not be in it
       */
      const [firstKey = position.key] = this.#api.blocks.getTextKeys({ block: blockIndex + 1 });

      this.#caretAdapter.updateIndex(
        Index.text([
          {
            blockIndex: blockIndex + 1,
            dataKey: createDataKey(firstKey),
            textRange: [0, 0],
          },
        ])
      );
    });
  }

  /**
   * Checks if the current user has neither a text caret nor a DOM selection in the editor, e.g. when they type
   * in a field outside it. A text change must not give them a caret then: it would take the focus from that field
   * @param userId - user who made the change
   */
  #isUserOutsideEditor(userId: string | number | undefined): boolean {
    if (userId !== this.config.userId || this.#api.selection.getCaret(userId)?.index instanceof TextIndex) {
      return false;
    }

    return !this.config.holder.contains(document.getSelection()?.anchorNode ?? null);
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

    const [start, end] = textRange!;

    const [startNode, startOffset] = getBoundaryPointByAbsoluteOffset(input, start);
    const [endNode, endOffset] = getBoundaryPointByAbsoluteOffset(input, end);
    const range = new Range();

    range.setStart(startNode, startOffset);

    let newCaretIndex: number | null = null;

    switch (action) {
      case EventAction.Added: {
        const text = data;
        const textNode = document.createTextNode(text);

        range.insertNode(textNode);

        newCaretIndex = start + text.length;
        break;
      }
      case EventAction.Removed: {
        range.setEnd(endNode, endOffset);

        range.deleteContents();

        break;
      }
    }

    input.normalize();

    if (newCaretIndex !== null && !this.#isUserOutsideEditor(userId)) {
      this.#caretAdapter.updateIndex(
        Index.text([{
          blockIndex: blockIndex,
          dataKey: createDataKey(key),
          textRange: [newCaretIndex, newCaretIndex],
        }]),
        userId
      );
    }
  };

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
