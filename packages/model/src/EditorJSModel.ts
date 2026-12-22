// Stryker disable all -- we don't count mutation test coverage fot this file as it just proxy calls to EditorDocument
/* istanbul ignore file -- we don't count test coverage fot this file as it just proxy calls to EditorDocument */
import { EditorDocument, type BlockNode } from './entities/index.js';
import {
  BlockAddedEvent,
  BlockRemovedEvent,
  TextAddedEvent,
  TextRemovedEvent,
  type TextIndex,
  type BlockIndex
} from '@editorjs/model-types';
import {
  type EditorDocumentSerialized,
  type Index,
  type BlockId,
  type BlockIndexOrId,
  type BlockNodeInit,
  type BlockNodeSerialized,
  EventAction,
  EventBus,
  EventType,
  type ModelEvents,
  type CaretManagerCaretUpdatedEvent,
  type CaretManagerEvents,
  BaseDocumentEvent,
  type ModifiedEventData
} from '@editorjs/model-types';
import { getContext, WithContext } from './utils/Context.js';
import type { Constructor } from './utils/types.js';
import { CaretManager } from './CaretManagement/index.js';

/**
 * Extends EditorJSModel with addEventListener overloads
 */
export interface EditorJSModel {
  /**
   * Overload for EditorDocument events
   */
  addEventListener<K extends ModelEvents>(type: EventType.Changed, listener: (event: K) => void, options?: AddEventListenerOptions | boolean): void;

  /**
   * Overload for CaretManager events
   */
  addEventListener<K extends CaretManagerEvents>(type: EventType.CaretManagerUpdated, listener: (event: K) => void, options?: AddEventListenerOptions | boolean): void;
}

/**
 * Event waiting in the model's queue
 */
interface QueuedEvent {
  /**
   * Event to dispatch, created when its change was applied
   */
  event: ModelEvents | CaretManagerEvents;

  /**
   * Block a BlockAddedEvent was produced for
   */
  addedBlock?: BlockNode;
}

/**
 * EditorJSModel is a wrapper around EditorDocument that prevent access to  internal structures
 */
export class EditorJSModel extends EventBus {
  /**
   * EditorDocument instance
   */
  #document: EditorDocument;

  /**
   * CaretManager instance
   */
  #caretManager: CaretManager;

  /**
   * Current user identifier
   */
  #currentUserId: string | number;

  /**
   * Events waiting to be dispatched, in the order their changes were applied
   */
  #eventQueue: QueuedEvent[] = [];

  /**
   * True while the queue is being drained
   */
  #isDispatching = false;

  /**
   * Block whose BlockAddedEvent is being dispatched
   */
  #blockBeingAdded: BlockNode | undefined;

  /**
   * Returns serialized data associated with the document
   *
   * Data contains:
   * - blocks - array of serialized blocks
   * - properties - JSON object with document properties (eg read-only)
   */
  public get serialized(): EditorDocument['serialized'] {
    return this.#document.serialized;
  }

  /**
   * Returns count of child BlockNodes of the EditorDocument.
   */
  public get length(): EditorDocument['length'] {
    return this.#document.length;
  }

  /**
   * Returns the serialised properties of the EditorDocument.
   */
  public get properties(): EditorDocument['properties'] {
    return this.#document.properties;
  }

  /**
   * True while a `Changed` or `CaretManagerUpdated` event is being dispatched, queued ones included
   */
  public get isDispatching(): boolean {
    return this.#isDispatching;
  }

  /**
   * Constructor for EditorJSModel class.
   * @param currentUserId - current user identifier
   * @param [parameters] - EditorDocument constructor arguments.
   * @param [parameters.children] - The child BlockNodes of the EditorDocument.
   * @param [parameters.properties] - The properties of the document.
   * @param [parameters.toolsRegistry] - ToolsRegistry instance for the current document. Defaults to a new ToolsRegistry instance.
   */
  constructor(currentUserId: string | number, ...parameters: ConstructorParameters<typeof EditorDocument>) {
    super();

    this.#currentUserId = currentUserId;
    this.#document = new EditorDocument(...parameters);
    this.#caretManager = new CaretManager();

    this.#caretManager.addEventListener(
      EventType.CaretManagerUpdated,
      (event: CustomEvent) => {
        const userId = getContext<string | number>();

        this.#eventQueue.push({
          event: new (event.constructor as Constructor<CaretManagerCaretUpdatedEvent>)(event.detail, userId),
        });
        this.#dispatchQueue();
      }
    );

    this.#listenAndBubbleDocumentEvents(this.#document);
  }

  /**
   * Fills the EditorDocument with the provided blocks.
   * @param document - document data to initialize
   */
  public initializeDocument(document: Partial<Omit<EditorDocumentSerialized, 'blocks'>> & { blocks: BlockNodeInit[] }): void {
    this.#document.initialize(document);
  }

  /**
   * Clear all blocks
   */
  public clearBlocks(): void {
    this.#document.clear();
  }

  /**
   *  Creates a new Caret instance in the model
   *  @param parameters - createCaret method parameters
   *  @param [parameters.index] - initial caret index
   */
  @WithContext
  public createCaret(...parameters: Parameters<CaretManager['createCaret']>): ReturnType<CaretManager['createCaret']> {
    return this.#caretManager.createCaret(...parameters);
  }

  /**
   * Returns a caret by user id
   * @param parameters - getCaret method parameters
   */
  public getCaret(...parameters: Parameters<CaretManager['getCaret']>): ReturnType<CaretManager['getCaret']> {
    return this.#caretManager.getCaret(...parameters);
  }

  /**
   * Updates caret instance in the model
   * @param _userId - user identifier which is being set to the context
   * @param parameters - updateCaret method parameters
   * @param parameters.caret - Caret instance to update
   */
  @WithContext
  public updateCaret(_userId: string | number, ...parameters: Parameters<CaretManager['updateCaret']>): ReturnType<CaretManager['updateCaret']> {
    console.trace();

    return this.#caretManager.updateCaret(...parameters);
  }

  /**
   * Removes caret instance from the model
   * @param _userId - user identifier which is being set to the context
   * @param parameters - removeCaret method parameters
   * @param parameters.caret - Caret instance to remove
   */
  @WithContext
  public removeCaret(_userId: string | number, ...parameters: Parameters<CaretManager['removeCaret']>): ReturnType<CaretManager['removeCaret']> {
    return this.#caretManager.removeCaret(...parameters);
  }

  /**
   * Returns property by name.
   * Returns undefined if property does not exist.
   * @param parameters - getProperty method parameters
   * @param parameters.name - The name of the property to return
   */
  public getProperty(...parameters: Parameters<EditorDocument['getProperty']>): ReturnType<EditorDocument['getProperty']> {
    return this.#document.getProperty(...parameters);
  }

  /**
   * Returns the BlockId for a block at the given index.
   * Returns undefined if no block exists at that index.
   * @param blockIndex - index of the block
   */
  public getBlockId(blockIndex: number): BlockId | undefined {
    if (blockIndex < 0 || blockIndex >= this.length) {
      return undefined;
    }

    return this.#document.getBlock(blockIndex).id;
  }

  /**
   * Returns the index of the block with the given id.
   * Returns -1 if no block with that id exists.
   * @param id - block id
   */
  public getBlockIndexById(id: BlockId | string): number {
    return this.#document.getBlockIndexById(id);
  }

  /**
   * Resolves a BlockIndexOrId to a numeric block index.
   * If a number is passed it is returned as-is.
   * If a BlockId is passed the index is looked up via the O(1) id map.
   * @param indexOrId - numeric index or block id
   * @throws Error if the id does not exist in the document
   */
  public resolveBlockIndex(indexOrId: BlockIndexOrId): number {
    return this.#document.resolveBlockIndex(indexOrId);
  }

  /**
   * Returns the serialized form of a single block without serializing the whole document.
   * @param blockIndexOrId - index or block id to look up
   */
  public getBlockSerialized(blockIndexOrId: BlockIndexOrId): BlockNodeSerialized {
    return this.#document.getBlock(blockIndexOrId).serialized;
  }

  /**
   * Updates a property of the EditorDocument.
   * Adds the property if it does not exist.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - setProperty method parameters
   * @param parameters.name - The name of the property to update
   * @param parameters.value - The value to update the property with
   */
  @WithContext
  public setProperty(_userId: string | number, ...parameters: Parameters<EditorDocument['setProperty']>): ReturnType<EditorDocument['setProperty']> {
    return this.#document.setProperty(...parameters);
  }

  /**
   * Adds a BlockNode to the EditorDocument at the specified index.
   * If no index is provided, the BlockNode will be added to the end of the array.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - addBlock method parameters
   * @param parameters.blockNodeData - The data to create the BlockNode with
   * @param parameters.index - The index at which to add the BlockNode
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public addBlock(_userId: string | number, ...parameters: Parameters<EditorDocument['addBlock']>): ReturnType<EditorDocument['addBlock']> {
    return this.#document.addBlock(...parameters);
  }

  /**
   * Removes a BlockNode from the EditorDocument at the specified index.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - removeBlock method parameters
   * @param parameters.index - The index of the BlockNode to remove
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public removeBlock(_userId: string | number, ...parameters: Parameters<EditorDocument['removeBlock']>): ReturnType<EditorDocument['removeBlock']> {
    return this.#document.removeBlock(...parameters);
  }

  /**
   * Inserts data to the specified index
   * @param _userId - user identifier which is being set to the context
   * @param index - index to insert data
   * @param data - data to insert (text or blocks)
   */
  @WithContext
  public insertData(_userId: string | number | undefined, index: Index, data: string | BlockNodeInit[]): void {
    this.#document.insertData(index, data);
  }

  /**
   * Removes data from the specified index
   * @param _userId - user identifier which is being set to the context
   * @param index - index to remove data from
   * @param data - text or blocks to remove
   */
  @WithContext
  public removeData(_userId: string | number | undefined, index: Index, data: string | BlockNodeInit[]): void {
    this.#document.removeData(index, data);
  }

  /**
   * Modifies data for the specific index
   * @param _userId - user identifier which is being set to the context
   * @param index - index of data to modify
   * @param data - data to modify (includes current and previous values)
   */
  @WithContext
  public modifyData(_userId: string | number | undefined, index: Index, data: ModifiedEventData): void {
    this.#document.modifyData(index, data);
  }

  /**
   * Creates a data node (ValueNode or TextNode) with the specified key in the BlockNode at the specified index.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - updateValue method parameters
   * @param parameters.blockIndex - The index of the BlockNode to update
   * @param parameters.dataKey - The key of the data node to create
   * @param parameters.value - The initial value of the data node
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public createDataNode(_userId: string | number, ...parameters: Parameters<EditorDocument['createDataNode']>): ReturnType<EditorDocument['createDataNode']> {
    if (this.#isRemovedBlockBeingAdded(parameters[0])) {
      return;
    }

    return this.#document.createDataNode(...parameters);
  }

  /**
   * Removes a data node (ValueNode or TextNode) with the specified key in the BlockNode at the specified index.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - updateValue method parameters
   * @param parameters.blockIndex - The index of the BlockNode to update
   * @param parameters.dataKey - The key of the data node to remove
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public removeDataNode(_userId: string | number, ...parameters: Parameters<EditorDocument['removeDataNode']>): ReturnType<EditorDocument['removeDataNode']> {
    return this.#document.removeDataNode(...parameters);
  }

  /**
   * Returns a data node by the block index and key
   * @param parameters - getDataNode method parameters
   * @param parameters.blockIndex - index of the BlockNode where data node is stored
   * @param parameters.dataKey - key of the node to get
   */
  public getDataNode<V = unknown>(...parameters: Parameters<EditorDocument['getDataNode']>): ReturnType<EditorDocument['getDataNode']> {
    if (this.#isRemovedBlockBeingAdded(parameters[0])) {
      return undefined;
    }

    return this.#document.getDataNode<V>(...parameters);
  }

  /**
   * Updates the ValueNode data associated with the BlockNode at the specified index.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - updateValue method parameters
   * @param parameters.blockIndex - The index of the BlockNode to update
   * @param parameters.dataKey - The key of the ValueNode to update
   * @param parameters.value - The new value of the ValueNode
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public updateValue(_userId: string | number, ...parameters: Parameters<EditorDocument['updateValue']>): ReturnType<EditorDocument['updateValue']> {
    return this.#document.updateValue(...parameters);
  }

  /**
   * Updates one plugin's per-block data on the BlockNode at the specified index.
   * @param _userId - user identifier which is being set to the context
   * @param parameters - updatePluginData method parameters
   * @param parameters.blockIndex - The index of the BlockNode to update
   * @param parameters.pluginName - Name the data is stored under, by convention the plugin's `name`
   * @param parameters.data - Keys to merge into the plugin's data
   * @throws Error if the index is out of bounds
   */
  @WithContext
  public updatePluginData(_userId: string | number, ...parameters: Parameters<EditorDocument['updatePluginData']>): ReturnType<EditorDocument['updatePluginData']> {
    return this.#document.updatePluginData(...parameters);
  }

  /**
   * Returns a text from the specified block and data key
   * @param parameters - getText method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.dataKey - key of the data
   */
  public getText(...parameters: Parameters<EditorDocument['getText']>): ReturnType<EditorDocument['getText']> {
    return this.#document.getText(...parameters);
  }

  /**
   * Inserts text to the specified block
   * @param _userId - user identifier which is being set to the context
   * @param parameters - insertText method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.dataKey - key of the data
   * @param parameters.text - text to insert
   * @param [parameters.start] - char index where to insert text
   */
  @WithContext
  public insertText(_userId: string | number, ...parameters: Parameters<EditorDocument['insertText']>): ReturnType<EditorDocument['insertText']> {
    return this.#document.insertText(...parameters);
  }

  /**
   * Removes text from specified block
   * @param _userId - user identifier which is being set to the context
   * @param parameters - removeText method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.dataKey - key of the data
   * @param [parameters.start] - start char index of the range
   * @param [parameters.end] - end char index of the range
   */
  @WithContext
  public removeText(_userId: string | number, ...parameters: Parameters<EditorDocument['removeText']>): ReturnType<EditorDocument['removeText']> {
    return this.#document.removeText(...parameters);
  }

  /**
   * Formats text in the specified block
   * @param _userId - user identifier which is being set to the context
   * @param parameters - format method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.dataKey - key of the data
   * @param parameters.tool - name of the Inline Tool to apply
   * @param parameters.start - start char index of the range
   * @param parameters.end - end char index of the range
   * @param [parameters.data] - Inline Tool data if applicable
   */
  @WithContext
  public format(_userId: string | number, ...parameters: Parameters<EditorDocument['format']>): ReturnType<EditorDocument['format']> {
    return this.#document.format(...parameters);
  }

  /**
   * Removes formatting from the specified block
   * @param _userId - user identifier which is being set to the context
   * @param parameters - unformat method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.key - key of the data
   * @param parameters.tool - name of the Inline Tool to remove
   * @param parameters.start - start char index of the range
   * @param parameters.end - end char index of the range
   */
  @WithContext
  public unformat(_userId: string | number, ...parameters: Parameters<EditorDocument['unformat']>): ReturnType<EditorDocument['unformat']> {
    return this.#document.unformat(...parameters);
  }

  /**
   * Returns fragments for the specified block, range, and inline tool
   * @param parameters - getFragments method parameters
   * @param parameters.blockIndex - index of the block
   * @param parameters.dataKey - key of the data
   * @param [parameters.tool] - name of the Inline Tool to remove
   * @param [parameters.start] - start char index of the range
   * @param [parameters.end] - end char index of the range
   */
  public getFragments(...parameters: Parameters<EditorDocument['getFragments']>): ReturnType<EditorDocument['getFragments']> {
    return this.#document.getFragments(...parameters);
  }

  /**
   * Returns all text inputs content of a block by its index or id.
   * Keys are dot-notation data keys; values are serialized text node content.
   * @param parameters - arguments forwarded to EditorDocument.getBlockTextContent
   */
  public getBlockTextContent(...parameters: Parameters<EditorDocument['getBlockTextContent']>): ReturnType<EditorDocument['getBlockTextContent']> {
    return this.#document.getBlockTextContent(...parameters);
  }

  /**
   * Exposing document for dev-tools
   *
   * USE ONLY FOR DEV PURPOSES
   */
  public devModeGetDocument(): EditorDocument {
    return this.#document;
  }

  /**
   * Listens to BlockNode events and bubbles re-emits them from the EditorJSModel instance
   * @param document - EditorDocument instance to listen to
   */
  #listenAndBubbleDocumentEvents(document: EditorDocument): void {
    document.addEventListener(
      EventType.Changed,
      (event: Event) => {
        if (!(event instanceof BaseDocumentEvent)) {
          console.error('EditorJSModel: EditorDocument should only emit BaseDocumentEvent objects');

          return;
        }

        const userId = getContext<string | number>();

        const index = event.detail.index.withDocumentId(this.#document.identifier);

        /**
         * Here could be any logic to filter EditorDocument events;
         */

        const queued: QueuedEvent = {
          event: new (event.constructor as Constructor<ModelEvents>)(
            index,
            event.detail.data,
            userId
          ),
        };

        if (event instanceof BlockAddedEvent) {
          queued.addedBlock = document.getBlock(event.detail.index.blockIndex);
        }

        this.#eventQueue.push(queued);

        /**
         * If update is made by a remote user, we might need to update current user's caret.
         * The caret is updated before listeners are called, but its event stays behind the change that moved it
         */
        const updateCaret = userId !== this.#currentUserId
          ? (): void => this.#updateUserCaretByRemoteChange(event)
          : undefined;

        this.#dispatchQueue(updateCaret);
      }
    );
  }

  /**
   * Dispatches queued events in the order their changes were applied.
   *
   * A change made by a listener is applied at once, but its event waits here until the current one has reached every
   * listener. Otherwise listeners after that one would receive the two events in reverse.
   * @param beforeDispatch - called before the first event is dispatched, may queue more events
   */
  #dispatchQueue(beforeDispatch?: () => void): void {
    /**
     * The outermost call is draining the queue and will get to these events
     */
    if (this.#isDispatching) {
      beforeDispatch?.();

      return;
    }

    this.#isDispatching = true;

    try {
      beforeDispatch?.();
    } finally {
      this.#drainQueue();
    }
  }

  /**
   * Empties the queue, including events queued meanwhile. An error doesn't stop it: the first one is rethrown at the end
   */
  #drainQueue(): void {
    const errors: unknown[] = [];

    /**
     * Iteration also visits the events that listeners push to the queue
     */
    for (const { event, addedBlock } of this.#eventQueue) {
      this.#blockBeingAdded = addedBlock;

      try {
        this.dispatchEvent(event);
      } catch (error) {
        errors.push(error);
      }
    }

    this.#eventQueue = [];
    this.#blockBeingAdded = undefined;
    this.#isDispatching = false;

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Checks if a call is addressed to a block that was removed before its BlockAddedEvent reached every listener.
   *
   * Its tool is built on that event and registers inputs by the block's id, which resolves to nothing by then, or to
   * another block added with the same id. So the BlockNode is compared, not the id.
   * @param blockIndexOrId - block the call is addressed to
   */
  #isRemovedBlockBeingAdded(blockIndexOrId: BlockIndexOrId): boolean {
    const block = this.#blockBeingAdded;

    return block !== undefined
      && blockIndexOrId === block.id
      && this.#document.getBlockById(block.id) !== block;
  }

  /**
   * Update current user's caret by the model event not from the current user
   * E.g. if another user inserts a character before the current user's caret, we need to update the caret
   * @param event - model event to update caret by
   */
  #updateUserCaretByRemoteChange(event: ModelEvents): void {
    const userCaret = this.#caretManager.getCaret(this.#currentUserId);

    if (userCaret === undefined || userCaret.index === null) {
      return;
    }

    const caretIndex = userCaret.index;
    const index = event.detail.index;
    let updatedIndex: Index | null = null;

    switch (true) {
      case (event instanceof TextAddedEvent):
      case (event instanceof TextRemovedEvent): {
        const textIndex = index as TextIndex;
        const textCaretIndex = caretIndex as TextIndex;

        if (textIndex.blockIndex !== textCaretIndex.blockIndex || textIndex.dataKey !== textCaretIndex.dataKey) {
          return;
        }

        if (textIndex.textRange![0] > textCaretIndex.textRange![0]) {
          return;
        }

        const delta = event.detail.data.length * (event.detail.action === EventAction.Added ? 1 : -1);

        updatedIndex = textCaretIndex.withTextRange([textCaretIndex.textRange![0] + delta, textCaretIndex.textRange![1] + delta]);

        break;
      }

      case (event instanceof BlockRemovedEvent):
      case (event instanceof BlockAddedEvent): {
        const blockIndex = index as BlockIndex;
        const blockCaretIndex = caretIndex as BlockIndex;

        if (blockIndex.blockIndex >= blockCaretIndex.blockIndex) {
          return;
        }

        /**
         * @todo if removed block is the one the caret currently in — move caret to the previous block
         */
        updatedIndex = blockCaretIndex.withBlockIndex(blockCaretIndex.blockIndex + (event.detail.action === EventAction.Added ? 1 : -1));

        break;
      }

      default:
        return;
    }

    if (updatedIndex !== null) {
      userCaret.update(updatedIndex);
    }
  }
}
