import { describe, it, expect, beforeEach } from '@jest/globals';
import type { CoreConfigValidated } from '@editorjs/sdk';
import type { BlockId, BlocksAPI as BlocksApiInterface, CoreConfig, EditorAPI, ModelEvents } from '@editorjs/sdk';
import { BlockAddedEvent, BlockToolAdapter, DataNodeRemovedEvent, EventBus, EventType, createDataKey, createPluginDataName } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import { UndoRedoManager } from './UndoRedoManager.js';

const USER_ID = 'undo-user';
const DOCUMENT_ID = 'undo-doc';
const PLUGIN = createPluginDataName('anchors');

/**
 * Reads the plugin's serialized data for the first block, or undefined when it stores none
 * @param model - model to read from
 */
function pluginData(model: InstanceType<typeof EditorJSModel>): Record<string, unknown> | undefined {
  return model.serialized.blocks[0].plugins?.[PLUGIN];
}

describe('UndoRedoManager integration with plugin data (real model)', () => {
  let model: InstanceType<typeof EditorJSModel>;
  let manager: InstanceType<typeof UndoRedoManager>;

  beforeEach(() => {
    model = new EditorJSModel(USER_ID, { identifier: DOCUMENT_ID });

    model.initializeDocument({
      blocks: [
        {
          name: 'paragraph',
          data: {},
        },
      ],
    });

    manager = new UndoRedoManager(
      model,
      new EventBus(),
      { userId: USER_ID } as CoreConfigValidated
    );
  });

  it('should undo the first write by removing the entry, and redo by restoring it', () => {
    model.updatePluginData(USER_ID, 0, PLUGIN, { id: 'intro' });

    expect(pluginData(model)).toEqual({ id: 'intro' });

    manager.undo();

    expect(pluginData(model)).toBeUndefined();

    manager.redo();

    expect(pluginData(model)).toEqual({ id: 'intro' });
  });

  it('should undo an update back to the previous value', () => {
    model.updatePluginData(USER_ID, 0, PLUGIN, { visible: true });
    model.updatePluginData(USER_ID, 0, PLUGIN, { visible: false });

    expect(pluginData(model)).toEqual({ visible: false });

    manager.undo();

    expect(pluginData(model)).toEqual({ visible: true });
  });

  it('should record nothing for a write that stores what is already stored', () => {
    model.updatePluginData(USER_ID, 0, PLUGIN, { id: 'intro' });
    model.updatePluginData(USER_ID, 0, PLUGIN, { visible: true });

    /**
     * A provider re-applying the state it just read, which is what happens every time a menu
     * item derives `isActive` from plugin data and the user activates it twice
     */
    model.updatePluginData(USER_ID, 0, PLUGIN, { visible: true });

    manager.undo();

    expect(pluginData(model)).toEqual({ id: 'intro' });
  });

  it('should leave other keys of the same plugin untouched when undoing one key', () => {
    model.updatePluginData(USER_ID, 0, PLUGIN, { id: 'intro' });
    model.updatePluginData(USER_ID, 0, PLUGIN, { visible: true });

    manager.undo();

    expect(pluginData(model)).toEqual({ id: 'intro' });
  });
});

/**
 * Adapter without DOM, does only what is common for all adapters
 */
class HeadlessAdapter extends BlockToolAdapter {
  /**
   * Nothing to update without DOM
   */
  protected handleModelUpdate(): void {
    return;
  }
}

/**
 * Creates an adapter connected to the first block, which uses the model the way BlocksAPI does
 * @param model - model to connect to
 */
function createAdapter(model: InstanceType<typeof EditorJSModel>): HeadlessAdapter {
  const api = {
    document: {
      onUpdate: (callback: EventListener) => {
        model.addEventListener(EventType.Changed, callback as unknown as (event: ModelEvents) => void);

        return () => model.removeEventListener(EventType.Changed, callback);
      },
    },
    blocks: {
      getIdByIndex: index => model.getBlockId(index),
      getData: ({ block, key }) => model.getDataNode(block as BlockId, key),
      createData: ({ block, key, initialData, isInitialization }) => model.createDataNode(USER_ID, block as BlockId, key, initialData, isInitialization),
      updateValue: ({ block, key, value }) => model.updateValue(USER_ID, block as BlockId, createDataKey(key), value),
    } as Partial<BlocksApiInterface>,
  } as unknown as EditorAPI;
  const adapter = new HeadlessAdapter({} as Required<CoreConfig>, api, new EventBus());

  adapter.setBlockId(model.getBlockId(0)!);

  return adapter;
}

describe('UndoRedoManager integration with block data (real model)', () => {
  const REMOTE_USER_ID = 'remote-user';
  const text = {
    $t: 't',
    value: '',
    fragments: [],
  };

  let model: InstanceType<typeof EditorJSModel>;
  let manager: InstanceType<typeof UndoRedoManager>;

  /**
   * Returns block's data the way it is saved
   * @param block - index of the block
   */
  const data = (block = 0): unknown => JSON.parse(JSON.stringify(model.serialized.blocks[block].data)) as unknown;

  /**
   * Makes the local user create the `text` input of a block when it is added, as tools do
   */
  const createInputsOfAddedBlocks = (): void => {
    model.addEventListener(EventType.Changed, (event: ModelEvents) => {
      if (event instanceof BlockAddedEvent && event.detail.data.data.text === undefined) {
        model.createDataNode(USER_ID, event.detail.index.blockIndex, 'text', text, true);
      }
    });
  };

  beforeEach(async () => {
    model = new EditorJSModel(USER_ID, { identifier: DOCUMENT_ID });
    model.initializeDocument({
      blocks: [{
        name: 'list',
        data: {
          style: 'ordered',
          items: [{ checked: false }],
        },
      }],
    });

    await Promise.resolve();

    manager = new UndoRedoManager(model, new EventBus(), { userId: USER_ID } as CoreConfigValidated);
  });

  it('should undo and redo a value change', () => {
    model.updateValue(USER_ID, 0, createDataKey('items.0.checked'), true);
    manager.undo();

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ checked: false }],
    });

    manager.redo();

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ checked: true }],
    });
  });

  it('should undo and redo adding and removing a data node', () => {
    model.createDataNode(USER_ID, 0, 'items.0', { content: text });
    model.removeDataNode(USER_ID, 0, 'items.1');
    manager.undo();

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ content: text }, { checked: false }],
    });

    manager.undo();

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ checked: false }],
    });

    manager.redo();
    manager.redo();

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ content: text }],
    });
  });

  it('should record only the block when a block with data is added', async () => {
    model.addBlock(USER_ID, {
      name: 'paragraph',
      data: { text },
    });
    await Promise.resolve();
    manager.undo();

    expect(model.length).toBe(1);

    manager.redo();
    await Promise.resolve();

    expect(data(1)).toEqual({ text });
  });

  it('should undo and redo removing a block', () => {
    const before = model.serialized.blocks;

    model.removeBlock(USER_ID, 0);
    manager.undo();

    expect(model.serialized.blocks).toEqual(before);

    manager.redo();

    expect(model.length).toBe(0);
  });

  it('should undo and redo a block together with the input its tool creates', () => {
    const removed: ModelEvents[] = [];

    createInputsOfAddedBlocks();
    model.addEventListener(EventType.Changed, (event: ModelEvents) => {
      if (event instanceof DataNodeRemovedEvent) {
        removed.push(event);
      }
    });

    model.addBlock(USER_ID, {
      name: 'paragraph',
      data: {},
    });
    manager.undo();

    expect(model.length).toBe(1);

    manager.redo();

    expect(data(1)).toEqual({ text });
    expect(removed).toEqual([]);
  });

  it.each([
    ['a remote block', () => model.addBlock(REMOTE_USER_ID, {
      name: 'paragraph',
      data: {},
    })],
    ['a loaded document', () => model.initializeDocument({
      blocks: [...model.serialized.blocks, {
        name: 'paragraph',
        data: {},
      }],
    })],
  ])('should not record an input which a tool creates for %s, and keep the redo stack', (_name, addBlock) => {
    createInputsOfAddedBlocks();
    model.updateValue(USER_ID, 0, createDataKey('style'), 'unordered');
    manager.undo();
    addBlock();
    manager.undo();

    expect(data(1)).toEqual({ text });

    manager.redo();

    expect(data()).toEqual(expect.objectContaining({ style: 'unordered' }));
  });

  it('should let a tool register a key after undoing its first change', () => {
    const adapter = createAdapter(model);

    adapter.registerValueKey<string>('note')('first');
    model.updateValue(USER_ID, 0, createDataKey('start'), 1);
    manager.undo();
    adapter.registerValueKey('start', 2);

    expect(data()).toEqual({
      style: 'ordered',
      items: [{ checked: false }],
      note: 'first',
      start: 2,
    });
  });

  it('should let a tool register a value key twice without initial data', () => {
    const adapter = createAdapter(model);

    adapter.registerValueKey('note');

    expect(() => adapter.registerValueKey('note')).not.toThrow();
  });
});
