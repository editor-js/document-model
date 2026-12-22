import type {
  BlockId,
  InlineFragment,
  InlineToolName,
  ModelEvents,
  TextNodeSerialized
} from '@editorjs/sdk';
import {
  createInlineToolName
} from '@editorjs/sdk';
import {
  TextFormattedEvent,
  TextUnformattedEvent
} from '@editorjs/sdk';
import { CaretAdapter } from '../CaretAdapter/index.js';
import { BlockPositions } from '../BlockPositions/index.js';
import type { CoreConfig, EditorAPI, InlineTool, ToolLoadedCoreEvent } from '@editorjs/sdk';
import { CoreEventType, EventBus } from '@editorjs/sdk';
import { surround } from '../utils/surround.js';
import { getBoundaryPointByAbsoluteOffset } from '../utils/getRelativeIndex.js';
import { expandRangeNodeBoundary } from '../utils/expandRangeNodeBoundary.js';
import { collectFragmentsToRender } from '../utils/collectFragmentsToRender.js';
import { inject, injectable } from 'inversify';
import { TOKENS } from '../tokens.js';

/**
 * Class handles on format model events and renders inline tools
 * Applies format to the model
 */
@injectable()
export class FormattingAdapter {
  /**
   * Editor's API
   */
  #api: EditorAPI;

  /**
   * Tools, attached to the inline tool adapter
   */
  #tools: Map<InlineToolName, InlineTool> = new Map();

  /**
   * Caret adapter instance for the input
   */
  #caretAdapter: CaretAdapter;

  /**
   * Resolves block indexes of model events
   */
  #blockPositions: BlockPositions;

  /**
   * Inputs rendered from the model in the current task. They may already show changes whose events are still queued
   */
  readonly #renderedInputs = new Set<HTMLElement>();

  /**
   * Releases the ToolLoaded and model update listeners on destroy
   */
  readonly #controller = new AbortController();

  /**
   * @param api - Editor's API
   * @param caretAdapter - caret adapter instance
   * @param eventBus - Editor's EventBus instance
   * @param blockPositions - resolves block indexes of model events
   */
  constructor(
    @inject(TOKENS.EditorAPI) api: EditorAPI,
    caretAdapter: CaretAdapter,
    eventBus: EventBus,
    blockPositions: BlockPositions
  ) {
    this.#api = api;
    this.#caretAdapter = caretAdapter;
    this.#blockPositions = blockPositions;

    /**
     * @todo maybe expose some limited information about tools via API so we don't need to store tools in the formatting adapter
     */
    eventBus.addEventListener(`core:${CoreEventType.ToolLoaded}`, (event: ToolLoadedCoreEvent) => {
      const { tool } = event.detail;

      if ('isInline' in tool && tool.isInline() === false) {
        return;
      }

      const toolInstance = tool.create();
      const name = createInlineToolName(tool.name);

      this.attachTool(name, toolInstance);
    }, { signal: this.#controller.signal });

    /**
     * Add event listener for model changes
     */
    this.#controller.signal.addEventListener(
      'abort',
      this.#api.document.onUpdate((event: ModelEvents) => this.#handleModelUpdates(event))
    );
  }

  /**
   * Allows to render formatting inside a passed input
   * @param input - input element to apply format to
   * @param inlineFragment - instance that contains index, toolName and toolData
   * @param inlineFragment.index - text range inside the input element
   * @param inlineFragment.toolName - name of the tool, which format to apply
   * @param inlineFragment.toolData - additional data for the tool
   */
  public formatElementContent(input: HTMLElement, inlineFragment: InlineFragment): void {
    const toolName = inlineFragment.tool;
    const toolData = inlineFragment.data;
    const textRange = inlineFragment.range;

    const tool = this.#tools.get(toolName);

    if (tool === undefined) {
      throw new Error(`FormattingAdapter: tool ${toolName} is not attached`);
    }

    try {
      const inlineElement = tool.createWrapper(toolData);

      surround(inlineElement, input, textRange);
    } catch (e) {
      console.error('Error while formatting element content', e);
    }
  }

  /**
   * Renders the whole input from the model's current text and fragments.
   *
   * The model may be ahead of the events delivered so far, so events of the current task must not be applied on top:
   * until it ends, {@link isRendered} is true for the input, and it should be rendered again instead
   * @param input - input element to render
   * @param content - text and fragments of the input
   */
  public renderInput(input: HTMLElement, content: Pick<TextNodeSerialized, 'value' | 'fragments'>): void {
    this.#renderedInputs.add(input);

    /**
     * The model delivers queued events synchronously, so none are left by the time a microtask runs
     */
    queueMicrotask(() => this.#renderedInputs.delete(input));

    input.textContent = content.value;

    content.fragments.forEach(fragment => this.formatElementContent(input, fragment));
  }

  /**
   * Checks if the input was rendered from the model in the current task
   * @param input - input element to check
   */
  public isRendered(input: HTMLElement): boolean {
    return this.#renderedInputs.has(input);
  }

  /**
   * Returns the current text and fragments of an input, or undefined if its block or data key is already removed
   * @param block - id of the block
   * @param key - data key of the input
   */
  public getInputContent(block: BlockId, key: string): TextNodeSerialized | undefined {
    if (this.#api.blocks.getIndexById(block) === -1) {
      return undefined;
    }

    return this.#api.blocks.getData({
      block,
      key,
    });
  }

  /**
   * Attaches an inline tool instance for formatting / DOM wrapping.
   * Keyboard shortcuts are handled by the Shortcuts core plugin via Selection API.
   * @param toolName - model inline tool name (from `createInlineToolName` in `@editorjs/model`)
   * @param tool - inline tool instance
   */
  public attachTool(toolName: InlineToolName, tool: InlineTool): void {
    this.#tools.set(toolName, tool);
  }

  /**
   * Stops listening to tool and model events and drops the attached inline tool instances
   */
  public destroy(): void {
    this.#controller.abort();

    /**
     * The attached instances are the tool facades' shared ones: their facades destroy them on editor teardown
     */
    this.#tools.clear();
  }

  /**
   * Detaches InlineTool from the adapter
   * @param toolName - name of the tool to be detached
   */
  public detachTool(toolName: InlineToolName): void {
    this.#tools.delete(toolName);
  }

  /**
   * Handles text format and unformat model events
   * @param event - model change event
   */
  #handleModelUpdates(event: ModelEvents): void {
    if (!(event instanceof TextFormattedEvent || event instanceof TextUnformattedEvent)) {
      return;
    }

    const tool = this.#tools.get(event.detail.data.tool);
    const { textRange, blockIndex, dataKey } = event.detail.index;

    if (tool === undefined || textRange === undefined || blockIndex === undefined || dataKey === undefined) {
      return;
    }
    const input = this.#caretAdapter.findInput(blockIndex, dataKey.toString());

    if (input === undefined) {
      console.warn('No input found for the index', event.detail.index);

      return;
    }

    const blockId = this.#blockPositions.getId(blockIndex);
    const content = blockId !== undefined ? this.getInputContent(blockId, dataKey.toString()) : undefined;

    /**
     * The input is already removed from the model, and the event about it is on its way
     */
    if (blockId === undefined || content === undefined) {
      return;
    }

    const inputContent = input.textContent;

    /**
     * The text was changed after formatting, and those events are still queued. The model's fragments
     * don't match the text on the page
     */
    if (this.isRendered(input) || inputContent !== content.value) {
      this.renderInput(input, content);

      return;
    }

    const rangeStart = Math.max(0, textRange[0] - 1);
    const rangeEnd = inputContent !== null ? Math.min(inputContent.length, textRange[1] + 1) : 0;
    const { start, end, fragments } = collectFragmentsToRender(
      (queryStart, queryEnd) => this.#api.text.getFragments({
        block: blockId,
        key: dataKey as string,
        start: queryStart,
        end: queryEnd,
      }),
      rangeStart,
      rangeEnd
    );

    this.#rerenderRange(input, start, end, fragments);
  }

  /**
   * Apply formatting of all affected fragments to the range with boundaries
   * @param input - input element to apply formatting to
   * @param leftBoundary - lower boundary of the range
   * @param rightBoundary - upper boundary of the range
   * @param affectedFragments - model fragments that are used to format the range
   */
  #rerenderRange(input: HTMLElement, leftBoundary: number, rightBoundary: number, affectedFragments: InlineFragment[]): void {
    const range = document.createRange();
    const [startNode, startOffset] = getBoundaryPointByAbsoluteOffset(input, leftBoundary);
    const [endNode, endOffset] = getBoundaryPointByAbsoluteOffset(input, rightBoundary);

    if (startOffset === 0) {
      range.setStartBefore(expandRangeNodeBoundary(startNode));
    } else {
      range.setStart(startNode, startOffset);
    }

    if (endOffset === endNode.textContent!.length) {
      range.setEndAfter(expandRangeNodeBoundary(endNode, true));
    } else {
      range.setEnd(endNode, endOffset);
    }

    /**
     * Rebuild the range from its plain text, then wrap the fragments in it.
     * The text goes in as a text node so it's never parsed as markup: literal `<b>` or `&lt;` in the text
     * would otherwise turn into elements or other characters, shifting offsets and injecting live HTML
     */
    const content = document.createDocumentFragment();

    content.append(document.createTextNode(range.toString()));

    for (const fragment of affectedFragments) {
      const tool = this.#tools.get(fragment.tool);

      if (tool === undefined) {
        continue;
      }

      const relativeStart = fragment.range[0] - leftBoundary;
      const relativeEnd = fragment.range[1] - leftBoundary;

      /**
       * Create wrapper element for the fragment
       */
      const wrapper = tool.createWrapper(fragment.data);

      surround(wrapper, content, [relativeStart, relativeEnd]);
    }

    range.extractContents();
    range.insertNode(content);
  }
}
