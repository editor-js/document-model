import { getContext } from '../../utils/Context.js';
import type { EditorDocument } from '../EditorDocument/index.js';
import { PluginDataNode } from '../PluginDataNode/index.js';
import { InvalidNodeTypeError } from './errors/InvalidNodeTypeError.js';
import { NonExistingKeyError } from './errors/NonExistingKeyError.js';
import type {
  BlockNodeConstructorParameters,
  BlockNodeData,
  BlockNodeDataValue,
  ChildNode
} from './types/index.js';
import { ValueNode } from '../ValueNode/index.js';
import { TextNode } from '../inline-text/index.js';
import type { InlineFragment, TextNodeSerialized, ValueSerialized } from '@editorjs/model-types';
import {
  PartialIndex,
  BlockChildType,
  createDataKey,
  createBlockId,
  generateBlockId,
  createBlockToolName,
  createPluginDataName,
  get,
  has,
  hasPositions,
  isArrayPosition,
  set,
  remove,
  insert,
  EventBus,
  EventType,
  BaseDocumentEvent,
  type DataKey,
  type BlockId,
  type BlockToolName,
  type PluginDataName,
  type PluginDataSerialized,
  type BlockNodeDataSerialized,
  type BlockNodeDataSerializedValue,
  type BlockNodeSerialized,
  type InlineToolData,
  type InlineToolName
} from '@editorjs/model-types';
import { NODE_TYPE_HIDDEN_PROP } from '@editorjs/model-types';
import { deepEqual } from '../../utils/deepEqual.js';
import { mapObject } from '../../utils/mapObject.js';
import type { DeepReadonly } from '../../utils/DeepReadonly.js';
import {
  DataNodeRemovedEvent,
  DataNodeAddedEvent
} from '@editorjs/model-types';
import { AlreadyExistingKeyError } from './errors/AlreadyExistingKeyError.js';
import { InvalidParentError } from './errors/InvalidParentError.js';

/**
 * BlockNode class represents a node in a tree-like structure used to store and manipulate Blocks in an editor document.
 * A BlockNode can contain one or more child nodes of type TextNode or ValueNode, and carries the
 * per-plugin data plugins use to store their own state for the block.
 */
export class BlockNode extends EventBus {
  /**
   * Unique identifier of the Block
   */
  #id: BlockId;

  /**
   * Field representing a name of the Tool created this Block
   */
  #name: BlockToolName;

  /**
   * Field representing the content of the Block
   */
  #data: BlockNodeData = {};

  /**
   * Field representing the parent EditorDocument of the BlockNode
   */
  #parent: EditorDocument | null;

  /**
   * Per-plugin data of this block, keyed by plugin name. The record has a null prototype because
   * names come from documents: assigning a `__proto__` key to an ordinary object creates no own
   * property, silently losing that plugin's data.
   */
  #plugins: Record<PluginDataName, PluginDataNode> = Object.create(null) as Record<PluginDataName, PluginDataNode>;

  /**
   * Constructor for BlockNode class.
   * @param args - BlockNode constructor arguments.
   * @param [args.id] - The unique identifier of the BlockNode. Auto-generated if not provided.
   * @param args.name - The name of the BlockNode.
   * @param [args.data] - The content of the BlockNode.
   * @param [args.parent] - The parent EditorDocument of the BlockNode.
   * @param [args.plugins] - Per-plugin data associated with the BlockNode.
   */
  constructor({
    id,
    name,
    data = {},
    parent,
    plugins = {},
  }: BlockNodeConstructorParameters) {
    super();

    this.#id = id !== undefined ? createBlockId(id) : generateBlockId();
    this.#name = createBlockToolName(name);
    this.#parent = parent ?? null;
    Object.entries(plugins).forEach(([pluginName, pluginData]) => {
      this.#createPluginDataNode(createPluginDataName(pluginName), pluginData);
    });

    this.#initialize(data);
  }

  /**
   * Allows accessing Block name
   */
  public get name(): string {
    return this.#name;
  }

  /**
   * Allows accessing Block data
   */
  public get data(): DeepReadonly<BlockNodeData> {
    return this.#data;
  }

  /**
   * Allows accessing Block unique identifier
   */
  public get id(): BlockId {
    return this.#id;
  }

  /**
   * Getter to access BlockNode parent
   */
  public get parent(): EditorDocument | null {
    return this.#parent;
  }

  /**
   * Getter to access the block's per-plugin data nodes
   */
  public get plugins(): Readonly<Record<string, PluginDataNode>> {
    return this.#plugins;
  }

  /**
   * Returns serialized object representing the BlockNode
   */
  public get serialized(): BlockNodeSerialized {
    const serializedData = mapObject(
      this.#data,
      entry => this.#serializeData(entry)
    );

    /**
     * Built through Object.fromEntries rather than by assignment: a plugin name is document data,
     * and assigning a `__proto__` key to a plain object would set its prototype instead of adding
     * the entry, silently dropping that plugin's data from the serialized block.
     */
    const serializedPlugins = Object.fromEntries(
      Object.entries(this.#plugins)
        .filter(([, pluginData]) => !pluginData.isEmpty)
        .map(([pluginName, pluginData]) => [pluginName, pluginData.serialized])
    ) as Record<string, PluginDataSerialized>;

    return {
      id: this.#id,
      name: this.#name,
      data: serializedData,
      plugins: serializedPlugins,
    };
  }

  /**
   * Returns data node by the key
   * @param dataKey - key of the node to get
   */
  public getDataNode<V = unknown>(dataKey: DataKey): ValueSerialized<V> | TextNodeSerialized | undefined {
    const node = get(this.data, dataKey as string);

    if (node === undefined) {
      return;
    }

    if (!(node instanceof TextNode) && !(node instanceof ValueNode)) {
      throw new InvalidNodeTypeError(dataKey, 'text or a value');
    }

    return node.serialized;
  }

  /**
   * Creates a node at passed key with initial data.
   * A key holding `undefined` counts as missing, as in the saved JSON, so it is filled.
   * An element inserted past the end of an array is added to its end, and the event carries its actual position
   * @param key - key for the node
   * @param data - initial data of the node
   * @param isInitialization - true if the data is a default every client creates on its own, so the event is marked as initialization.
   * The server never gets such a node, so later positions in its arrays or text would point to another place there
   * @throws {Error} if a default adds array elements or text
   * @throws {AlreadyExistingKeyError} if the key outside of an array already holds something
   * @throws {InvalidParentError} if the key is inside of a value or a text, or isn't a position in an array
   */
  public createDataNode(key: DataKey, data: BlockNodeDataSerializedValue, isInitialization = false): void {
    if (isInitialization && this.#addsPositions(key, data)) {
      throw new Error(`Can't create "${key}" as a default, because it adds array elements or text. Put them in the data of the block, or add them when the user edits it`);
    }

    const dataKey = this.#limitPositions(key);

    if (this.#isEmptyValue(dataKey) && data === undefined) {
      return;
    }

    this.#addNode(dataKey, this.#mapSerializedDataToNodes(data, dataKey as string));

    this.dispatchEvent(new DataNodeAddedEvent(new PartialIndex({ dataKey }), data, getContext<string | number>()!, isInitialization));
  };

  /**
   * Creates a node at passed key with initial data. If the key already holds something, it is replaced.
   * Array elements are never replaced: the new one is inserted before the existing one.
   * Putting the same data again changes nothing, so inputs of the node aren't created again
   * @param key - key for the node
   * @param data - initial data of the node
   */
  public putDataNode(key: DataKey, data: BlockNodeDataSerializedValue): void {
    const dataKey = this.#limitPositions(key);

    if (!has(this.#data, dataKey as string) || this.#isArrayElement(dataKey) || this.#isEmptyValue(dataKey)) {
      this.createDataNode(dataKey, data);

      return;
    }

    if (this.#holdsData(dataKey, data)) {
      return;
    }

    this.#replaceNode(dataKey, this.#mapSerializedDataToNodes(data, dataKey as string));
  }

  /**
   * Checks if the key outside of an array already holds the same data, so putting it would change nothing
   * @param dataKey - key to check
   * @param data - serialized data to compare with
   */
  #holdsData(dataKey: DataKey, data: BlockNodeDataSerializedValue): boolean {
    const node = get<BlockNodeDataValue>(this.#data, dataKey as string);

    if (node === undefined || this.#isArrayElement(dataKey)) {
      return false;
    }

    return deepEqual(this.#serializeData(this.#mapSerializedDataToNodes(data, dataKey as string)), this.#serializeData(node));
  }

  /**
   * Sets the value at passed key. If the key holds something other than a value, it is replaced
   * @param dataKey - key of the value
   * @param value - new value
   */
  public putValue(dataKey: DataKey, value: unknown): void {
    if (!has(this.#data, dataKey as string) || get(this.#data, dataKey as string) instanceof ValueNode) {
      this.updateValue(dataKey, value);

      return;
    }

    /**
     * The value can be an object or an array, which createDataNode() would map to a node per member
     */
    this.#replaceNode(dataKey, this.#createValueNode(dataKey, value));
  }

  /**
   * Checks if creating a node would add something addressed by a position: an element of an array, also a missing one for a key inside of it,
   * or data with array elements or a text in it
   * @param dataKey - key for the node
   * @param data - initial data of the node
   */
  #addsPositions(dataKey: DataKey, data: BlockNodeDataSerializedValue): boolean {
    const segments = (dataKey as string).split('.');

    return hasPositions(data) || segments.some((segment, i) => {
      const isLast = i === segments.length - 1;

      return i > 0 && isArrayPosition(segment) && (isLast || !has(this.#data, segments.slice(0, i + 1)));
    });
  }

  /**
   * Removes a node with the passed key
   * @param dataKey - key of the node to remove
   */
  public removeDataNode(dataKey: DataKey): void {
    if (!has(this.#data, dataKey as string)) {
      return;
    }

    const nodeData = this.#serializeData(get<BlockNodeDataValue>(this.#data, dataKey as string)!);

    remove(this.#data, dataKey as string);

    const index = new PartialIndex({ dataKey });

    this.dispatchEvent(new DataNodeRemovedEvent(index, nodeData, getContext<string | number>()!));
  }

  /**
   * Updates one plugin's per-block data, creating the plugin's entry when the block has none yet.
   * Each key is applied separately, so each change is emitted as its own event.
   * @param pluginName - Name the data is stored under, by convention the plugin's `name`
   * @param data - Keys to merge into the plugin's data; a key set to `undefined` is removed
   */
  public updatePluginData(pluginName: PluginDataName, data: Record<string, unknown>): void {
    if (pluginName.length === 0) {
      throw new Error('BlockNode: plugin data name must not be empty');
    }

    const pluginData = this.#plugins[pluginName] ?? this.#createPluginDataNode(pluginName);

    Object.entries(data)
      .forEach(([key, value]) => {
        pluginData.update(key, value);
      });
  }

  /**
   * Updates the ValueNode data associated with this BlockNode
   * @param dataKey - The key of the ValueNode to update
   * @param value - The new value of the ValueNode
   */
  public updateValue<T = unknown>(dataKey: DataKey, value: T): void {
    try {
      this.#validateKey(dataKey, ValueNode);
    } catch (error) {
      if (!(error instanceof NonExistingKeyError)) {
        throw error;
      }

      /**
       * In case there is no data key for the value, we need to create a new ValueNode
       */
      this.#clearParents(dataKey);
      set(this.#data, dataKey as string, this.#createValueNode(dataKey));
    }

    const node = get(this.#data, dataKey as string) as ValueNode<T>;

    node.update(value);
  }

  /**
   * Returns a text value for the specified data key
   * @param dataKey - key of the data
   */
  public getText(dataKey: DataKey): string {
    this.#validateKey(dataKey, TextNode);

    const node = get(this.#data, dataKey as string) as TextNode;

    return node.serialized.value;
  }

  /**
   * Inserts text to the specified text node by index, by default appends text to the end of the current value
   * @param dataKey - key of the data
   * @param text - text to insert
   * @param [start] - char index where to insert text
   */
  public insertText(dataKey: DataKey, text: string, start?: number): void {
    try {
      this.#validateKey(dataKey, TextNode);
    } catch (error) {
      if (!(error instanceof NonExistingKeyError)) {
        throw error;
      }

      /**
       * The text would be empty, so there is only one valid position. It is checked first, to not leave an empty text which nobody knows about
       */
      if (start !== undefined && start !== 0) {
        throw new Error(`Index ${start} is not in valid range [0, 0]`);
      }

      /**
       * In case there is no data key for the text, we need to create a new TextNode
       */
      this.#clearParents(dataKey);
      set(this.#data, dataKey as string, this.#createTextNode(dataKey));
    }

    const node = get(this.#data, dataKey as string) as TextNode;

    node.insertText(text, start);
  }

  /**
   * Removes text from specified text node
   * @param dataKey - key of the data
   * @param [start] - start char index of the range
   * @param [end] - end char index of the range
   */
  public removeText(dataKey: DataKey, start?: number, end?: number): string {
    this.#validateKey(dataKey, TextNode);

    const node = get(this.#data, dataKey as string) as TextNode;

    return node.removeText(start, end);
  }

  /**
   * Formats text in the specified text node
   * @param dataKey - key of the data
   * @param tool - name of the Inline Tool to apply
   * @param start - start char index of the range
   * @param end - end char index of the range
   * @param [data] - Inline Tool data if applicable
   */
  public format(dataKey: DataKey, tool: InlineToolName, start: number, end: number, data?: InlineToolData): void {
    this.#validateKey(dataKey, TextNode);

    const node = get(this.#data, dataKey as string) as TextNode;

    node.format(tool, start, end, data);
  }

  /**
   * Removes formatting from the specified text node
   * @param key - key of the data
   * @param tool - name of the Inline Tool to remove
   * @param start - start char index of the range
   * @param end - end char index of the range
   */
  public unformat(key: DataKey, tool: InlineToolName, start: number, end: number): void {
    this.#validateKey(key, TextNode);

    const node = get(this.#data, key as string) as TextNode;

    node.unformat(tool, start, end);
  }

  /**
   * Returns all fragments of the text node by range
   * If the name of the Inline Tool is passed, then only fragments of this Inline Tool will be returned
   * @param dataKey - key of the data
   * @param [start] - start char index of the range
   * @param [end] - end char index of the range
   * @param [tool] - name of the Inline Tool
   * @throws {Error} if data with passed key does not exist
   */
  public getFragments(dataKey: DataKey, start?: number, end?: number, tool?: InlineToolName): InlineFragment[] {
    this.#validateKey(dataKey, TextNode);

    const node = get<TextNode>(this.#data, dataKey as string)!;

    return node.getFragments(start, end, tool);
  }

  /**
   * Returns all text inputs content
   */
  public getTextContent(): Record<DataKey, TextNodeSerialized> {
    return this.#getTextContent(this.#data);
  }

  /**
   * Recursively iterates over data and collects all the text inputs content
   * @param data - data to collect text from
   * @param prefix - key prefix for nested data
   */
  #getTextContent(data: BlockNodeData | BlockNodeData[] = this.#data, prefix = ''): Record<DataKey, TextNodeSerialized> {
    const result: Record<DataKey, TextNodeSerialized> = {};

    const entries = Array.isArray(data)
      ? data.map((item, index) => [index, item] as const)
      : Object.entries(data);

    for (const [key, value] of entries) {
      const fullKey = prefix ? `${prefix}.${key}` : String(key);

      if (value instanceof TextNode) {
        result[fullKey as DataKey] = value.serialized;
      } else if (Array.isArray(value)) {
        Object.assign(result, this.#getTextContent(value, fullKey));
      } else if (typeof value === 'object' && value !== null && !(value instanceof ValueNode)) {
        Object.assign(result, this.#getTextContent(value as BlockNodeData, fullKey));
      }
    }

    return result;
  }

  /**
   * Initializes BlockNode with passed block data
   * @param data - block data
   */
  #initialize(data: BlockNodeDataSerialized): void {
    for (const [key, value] of Object.entries(data)) {
      const dataKey = createDataKey(key);

      const node = this.#mapSerializedDataToNodes(value, key);

      this.#addNode(dataKey, node);

      /**
       * Capture the context synchronously before entering the microtask,
       * because the WithContext wrapper will have already popped the stack
       * by the time the queued callback runs.
       */
      const userId = getContext<string | number>();

      /**
       * Need to delay the event so the order is
       * 1. BlockNodeAdded
       * 2. DataNodeAdded
       *
       * If done in sync, DataNodeAdded would be fired first
       */
      queueMicrotask(() => {
        /**
         * The node could be removed or replaced meanwhile, and listeners already know about it
         */
        if (get(this.#data, key) !== node) {
          return;
        }

        /**
         * A listener could change the node meanwhile, so the event carries its current data
         */
        this.dispatchEvent(new DataNodeAddedEvent(new PartialIndex({ dataKey }), this.#serializeData(node), userId!, true));
      });
    }
  }

  /**
   * Puts a node to the data. Doesn't dispatch any events
   * @param dataKey - key for the node
   * @param node - node or several nodes to put
   * @throws {AlreadyExistingKeyError} if the key outside of an array already holds something
   * @throws {InvalidParentError} if the key is inside of a value or a text, or isn't a position in an array
   */
  #addNode(dataKey: DataKey, node: BlockNodeData | BlockNodeDataValue): void {
    this.#clearParents(dataKey);

    if (this.#isArrayElement(dataKey)) {
      insert(this.#data, dataKey as string, node);

      return;
    }

    if (has(this.#data, dataKey as string) && !this.#isEmptyValue(dataKey)) {
      throw new AlreadyExistingKeyError(dataKey);
    }

    set(this.#data, dataKey as string, node);
  }

  /**
   * Replaces a node. Both events are dispatched when the new node is already in place: otherwise the key would be missing while
   * DataNodeRemovedEvent is dispatched, and a tool could create it in reaction
   * @param dataKey - key of the node
   * @param node - node or several nodes to put
   */
  #replaceNode(dataKey: DataKey, node: BlockNodeData | BlockNodeDataValue): void {
    const index = new PartialIndex({ dataKey });
    const userId = getContext<string | number>()!;
    const previous = this.#serializeData(get<BlockNodeDataValue>(this.#data, dataKey as string)!);

    remove(this.#data, dataKey as string);
    this.#addNode(dataKey, node);

    this.dispatchEvent(new DataNodeRemovedEvent(index, previous, userId));

    /**
     * A listener could remove or replace the new node, and has dispatched events about it then. If it has only changed or moved the node,
     * the event has to carry the current data and key
     */
    const currentKey = this.#findKey(node);

    if (currentKey === undefined) {
      return;
    }

    this.dispatchEvent(new DataNodeAddedEvent(new PartialIndex({ dataKey: currentKey as DataKey }), this.#serializeData(node), userId));
  }

  /**
   * Returns the key a node is at, or undefined if it isn't in the block
   * @param node - node to look for
   * @param data - part of the data to look in
   */
  #findKey(node: BlockNodeData | BlockNodeDataValue, data: BlockNodeData | BlockNodeDataValue = this.#data): string | undefined {
    if (data instanceof ValueNode || data instanceof TextNode) {
      return undefined;
    }

    for (const [key, member] of Object.entries(data as Record<string, BlockNodeDataValue>)) {
      if (member === node) {
        return key;
      }

      const innerKey = this.#findKey(node, member);

      if (innerKey !== undefined) {
        return `${key}.${innerKey}`;
      }
    }

    return undefined;
  }

  /**
   * Makes sure the key can be added to its parent. A value isn't an object, so members can't be added to it. An array holds only elements,
   * and a member with another name wouldn't be saved.
   * The exception is a parent holding `undefined`: it counts as missing, so it is removed to be created again as an object or an array
   * @param dataKey - key to be added
   * @throws {InvalidParentError} if the key is inside of a value or a text, or isn't a position in an array
   */
  #clearParents(dataKey: DataKey): void {
    const segments = (dataKey as string).split('.');

    for (let length = 1; length < segments.length; length++) {
      const parentKey = segments.slice(0, length).join('.') as DataKey;

      if (this.#isEmptyValue(parentKey)) {
        remove(this.#data, parentKey as string);

        return;
      }

      const parent = get(this.#data, parentKey as string);

      if (parent instanceof ValueNode || parent instanceof TextNode || (Array.isArray(parent) && !isArrayPosition(segments[length]))) {
        throw new InvalidParentError(dataKey, parentKey);
      }
    }
  }

  /**
   * Replaces positions past the end of their arrays with the position after the last element.
   * An element can't be added further: the array would have holes, which are saved as `null`
   * @param dataKey - key to check
   */
  #limitPositions(dataKey: DataKey): DataKey {
    const segments = (dataKey as string).split('.');

    segments.forEach((segment, i) => {
      if (i === 0 || !isArrayPosition(segment)) {
        return;
      }

      const parent = get(this.#data, segments.slice(0, i));

      if (Array.isArray(parent) || parent === undefined || this.#isEmptyValue(segments.slice(0, i).join('.') as DataKey)) {
        segments[i] = String(Math.min(Number(segment), Array.isArray(parent) ? parent.length : 0));
      }
    });

    return segments.join('.') as DataKey;
  }

  /**
   * Checks if the key points to an element of an existing array
   * @param dataKey - key to check
   */
  #isArrayElement(dataKey: DataKey): boolean {
    return Array.isArray(get(this.#data, (dataKey as string).split('.').slice(0, -1)));
  }

  /**
   * Checks if the key outside of an array holds a value which is `undefined`.
   * It stays in the model when the first change of a value is undone, but isn't saved, so clients can't tell if the node exists
   * @param dataKey - key to check
   */
  #isEmptyValue(dataKey: DataKey): boolean {
    const node = get(this.#data, dataKey as string);

    return !this.#isArrayElement(dataKey) && node instanceof ValueNode && node.value === undefined;
  }

  /**
   * Recursively serializes data value
   * @param data - data to serialize
   */
  #serializeData(data: BlockNodeDataValue): BlockNodeDataSerializedValue {
    if (Array.isArray(data)) {
      return data.map(entry => this.#serializeData(entry)) as BlockNodeDataSerialized[];
    }

    if (data instanceof ValueNode || data instanceof TextNode) {
      return data.serialized;
    }

    return mapObject(data, entry => this.#serializeData(entry));
  };

  /**
   * Recursively maps serialized data to BlockNodeData
   *
   * 1. If value is an object with NODE_TYPE_HIDDEN_PROP, then it's a serialized node.
   * a. If NODE_TYPE_HIDDEN_PROP is BlockChildType.Value, then it's a serialized ValueNode
   * b. If NODE_TYPE_HIDDEN_PROP is BlockChildType.Text, then it's a serialized TextNode
   * 2. If value is an array, then it's an array of serialized nodes, so map it recursively
   * 3. If value is an object without NODE_TYPE_HIDDEN_PROP, then it's a JSON object, so map it recursively
   * 4. Otherwise, it's a primitive value, so create a ValueNode with it
   * @param value - serialized value
   * @param key - keypath of the current value
   */
  #mapSerializedDataToNodes(value: BlockNodeDataSerializedValue, key: string): BlockNodeData | BlockNodeDataValue {
    if (Array.isArray(value)) {
      return value.map((v, i) => this.#mapSerializedDataToNodes(v, `${key}.${i}`)) as BlockNodeData[] | ChildNode[];
    }

    if (typeof value === 'object' && value !== null) {
      if (NODE_TYPE_HIDDEN_PROP in value) {
        switch (value[NODE_TYPE_HIDDEN_PROP]) {
          case BlockChildType.Value: {
            return this.#createValueNode(createDataKey(key), value);
          }
          case BlockChildType.Text: {
            return this.#createTextNode(createDataKey(key), value as TextNodeSerialized);
          }
        }
      }

      return mapObject(value as BlockNodeDataSerialized, (v, k) => this.#mapSerializedDataToNodes(v, createDataKey(`${key}.${k}`) as string));
    }

    const node = new ValueNode({ value });

    this.#listenAndBubbleValueNodeEvent(node, createDataKey(key));

    return node;
  };

  /**
   * Creates new text node with passed key and initial value
   * @param key - DataKey for the new text node
   * @param value - initial value for the new text node
   */
  #createTextNode(key: DataKey, value?: TextNodeSerialized): TextNode {
    const node = new TextNode(value);

    this.#listenAndBubbleTextNodeEvent(node, key);

    return node;
  }

  /**
   * Creates new value node with passed key and initial value
   * @param key - DataKey for the new value node
   * @param value - initial value for the new value node
   */
  #createValueNode(key: DataKey, value?: BlockNodeDataSerializedValue): ValueNode {
    const node = new ValueNode({ value });

    this.#listenAndBubbleValueNodeEvent(node, key);

    return node;
  };

  /**
   * Validates data key and node type
   * @param key - key to validate
   * @param [Node] - node type to check
   */
  #validateKey(key: DataKey, Node?: typeof ValueNode | typeof TextNode): void {
    if (!has(this.#data, key as string) || (Node === TextNode && this.#isEmptyValue(key))) {
      throw new NonExistingKeyError(key);
    }

    if (Node && !(get(this.#data, key as string) instanceof Node)) {
      throw new InvalidNodeTypeError(key, Node.name);
    }
  }

  /**
   * Listens to TextNode events and bubbles them to the BlockNode
   * @param node - TextNode to listen to
   * @param key - TextNode key in the BlockNode data
   */
  #listenAndBubbleTextNodeEvent(node: TextNode, key: DataKey): void {
    node.addEventListener(
      EventType.Changed,
      (event: Event): void => {
        if (!(event instanceof BaseDocumentEvent)) {
          // Stryker disable next-line StringLiteral
          console.error('BlockNode: TextNode should only emit BaseDocumentEvent');

          return;
        }

        this.dispatchEvent(
          event.withIndex(new PartialIndex({
            textRange: (event.detail.index as PartialIndex).textRange,
            dataKey: key,
          }))
        );
      }
    );
  }

  /**
   * Listens to ValueNode events and bubbles them to the BlockNode
   * @param node - ValueNode to listen to
   * @param key - ValueNode key in the BlockNode data
   */
  #listenAndBubbleValueNodeEvent(node: ValueNode, key: DataKey): void {
    node.addEventListener(
      EventType.Changed,
      (event: Event): void => {
        if (!(event instanceof BaseDocumentEvent)) {
          // Stryker disable next-line StringLiteral
          console.error('BlockNode: ValueNode should only emit BaseDocumentEvent');

          return;
        }

        this.dispatchEvent(event.withIndex(new PartialIndex({ dataKey: key })));
      }
    );
  }

  /**
   * Creates a PluginDataNode for the passed name and starts bubbling its events.
   *
   * The node is created empty even when initial data is passed, and the listener is attached
   * before any value is set, because PluginDataNode dispatches synchronously: attaching later
   * would drop the events of the very first write.
   * @param name - Name the data is stored under
   * @param data - Initial data, applied after the listener is attached
   */
  #createPluginDataNode(name: PluginDataName, data?: PluginDataSerialized): PluginDataNode {
    const pluginData = new PluginDataNode({ name });

    this.#listenAndBubblePluginDataEvent(pluginData, name);

    this.#plugins[name] = pluginData;

    if (data !== undefined) {
      Object.entries(data).forEach(([key, value]) => pluginData.update(key, value));
    }

    return pluginData;
  }

  /**
   * Listens to PluginDataNode events and bubbles them to the BlockNode
   * @param pluginData - PluginDataNode to listen to
   * @param name - Name the data is stored under
   */
  #listenAndBubblePluginDataEvent(pluginData: PluginDataNode, name: PluginDataName): void {
    pluginData.addEventListener(
      EventType.Changed,
      (event: Event): void => {
        if (!(event instanceof BaseDocumentEvent)) {
          // Stryker disable next-line StringLiteral
          console.error('BlockNode: PluginDataNode should only emit BaseDocumentEvent');

          return;
        }

        this.dispatchEvent(
          event.withIndex(new PartialIndex({
            pluginKey: (event.detail.index as PartialIndex).pluginKey,
            pluginName: name,
          }))
        );
      }
    );
  }
}
