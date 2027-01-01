/* eslint-disable @typescript-eslint/no-magic-numbers */
import { jest, beforeEach, afterEach, describe, it, expect } from '@jest/globals';
import type { CoreConfigValidated, TextIndex } from '@editorjs/sdk';
// @ts-expect-error - TS don't import types via import() so have to import them here as well
import type { BlocksManager } from '../components/BlockManager';
// @ts-expect-error - TS don't import types via import() so have to import them here as well
import type ToolsManager from '../tools/ToolsManager';
import type { TextNodeSerialized } from '@editorjs/sdk';
import { EventBus, EventType, BlockAddedEvent, BlockRemovedEvent, BlockChildType, NODE_TYPE_HIDDEN_PROP, Index, createDataKey } from '@editorjs/sdk';
import type { InlineFragment } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import type { OutputData } from 'editorjs-v2';
const USER_ID = 'integration-user';
const DOCUMENT_ID = 'integration-doc';

/**
 * Mock console.error to suppress expected error logs
 */
console.error = jest.fn();

/**
 * Mock ToolsManager — tools rendering is not part of this integration scope
 */
jest.unstable_mockModule('../tools/ToolsManager', () => ({
  default: jest.fn(() => ({
    blockTools: {
      get: jest.fn((name: string) => ({
        name,
        /**
         * No conversion config: a merge absorbs the block's first text input
         */
        options: {},
        create: jest.fn(() => ({
          render: jest.fn(() => Promise.resolve(document.createElement('div'))),
        })),
      })),
    },
  })),
}));

const ToolsManager = (await import('../tools/ToolsManager')).default;
const { BlocksManager } = await import('../components/BlockManager.js');
const { BlockMerger } = await import('../components/BlockMerger.js');
const { BlocksAPI } = await import('./BlocksAPI.js');
const { composeDataFromVersion2 } = await import('../utils/composeDataFromVersion2.js');

/**
 * Block as compared in the merge tests
 */
interface MergedBlock {
  /** Block id */
  id: string;
  /** Tool name */
  name: string;
  /** Block data */
  data: unknown;
}

describe('BlocksAPI integration (real model, mocked tools)', () => {
  let model: InstanceType<typeof EditorJSModel>;
  let eventBus: InstanceType<typeof EventBus>;
  let blocksManager: BlocksManager;
  let blocksAPI: InstanceType<typeof BlocksAPI>;

  const config = {
    defaultBlock: 'paragraph',
    userId: USER_ID,
    documentId: DOCUMENT_ID,
    holder: {} as HTMLElement,
  } as CoreConfigValidated;

  beforeEach(() => {
    model = new EditorJSModel(USER_ID, { identifier: DOCUMENT_ID });
    eventBus = new EventBus();

    // @ts-expect-error — mock constructor
    const toolsManager = new ToolsManager();

    blocksManager = new BlocksManager(
      model,
      eventBus,
      toolsManager,
      config
    );

    /**
     * The same model instance the manager uses: methods that read the document directly
     * (getIdByIndex, getData, getPluginData) would otherwise see an empty document.
     */
    blocksAPI = new BlocksAPI(
      blocksManager,
      config,
      model,
      new BlockMerger(model, toolsManager, config)
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('insert()', () => {
    it('should add a block to an empty document and model.length becomes 1', () => {
      blocksAPI.insert({
        type: 'paragraph',
        data: {},
      });

      expect(model.length).toBe(1);
      expect(model.serialized.blocks[0]).toEqual(
        expect.objectContaining({ name: 'paragraph' })
      );
    });

    it('creates the block with the data it was inserted with', () => {
      blocksAPI.insert({
        type: 'header',
        data: { level: 2 },
      });

      expect(model.serialized.blocks[0].data).toEqual({ level: 2 });
    });

    it('should insert a block at the specified index', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.insert({
        type: 'header',
        data: { text: 'Title' },
        index: 1,
      });

      expect(model.length).toBe(3);
      expect(model.serialized.blocks[1]).toEqual(
        expect.objectContaining({ name: 'header' })
      );
    });

    it('should use the default block type when type is omitted', () => {
      blocksAPI.insert();

      expect(model.length).toBe(1);
      expect(model.serialized.blocks[0]).toEqual(
        expect.objectContaining({ name: 'paragraph' })
      );
    });

    it('should replace a block at the given index when replace flag is set', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.insert({
        type: 'header',
        data: {},
        index: 0,
        replace: true,
      });

      expect(model.length).toBe(2);
      expect(model.serialized.blocks[0]).toEqual(
        expect.objectContaining({ name: 'header' })
      );
    });
  });

  describe('insertMany()', () => {
    it('should insert multiple blocks at the specified index', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.insertMany({
        blocks: [
          {
            name: 'header',
            data: {},
          },
          {
            name: 'image',
            data: {},
          },
        ],
        index: 0,
      });

      expect(model.length).toBe(3);
      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({ name: 'header' }));
      expect(model.serialized.blocks[1]).toEqual(expect.objectContaining({ name: 'image' }));
      expect(model.serialized.blocks[2]).toEqual(expect.objectContaining({ name: 'paragraph' }));
    });

    it('should append blocks at the end when index is omitted', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.insertMany({
        blocks: [
          {
            name: 'header',
            data: {},
          },
          {
            name: 'list',
            data: {},
          },
        ],
      });

      expect(model.length).toBe(3);
      expect(model.serialized.blocks[1]).toEqual(expect.objectContaining({ name: 'header' }));
      expect(model.serialized.blocks[2]).toEqual(expect.objectContaining({ name: 'list' }));
    });
  });

  describe('delete()', () => {
    it('should remove a block at the given index', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({
        type: 'header',
        index: 1,
      });
      blocksAPI.insert({
        type: 'list',
        index: 2,
      });

      blocksAPI.delete({ block: 1 });

      expect(model.length).toBe(2);
      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({ name: 'paragraph' }));
      expect(model.serialized.blocks[1]).toEqual(expect.objectContaining({ name: 'list' }));
    });

    it('should remove the first block when index is 0', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({
        type: 'header',
        index: 1,
      });

      blocksAPI.delete({ block: 0 });

      expect(model.length).toBe(1);
      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({ name: 'header' }));
    });

    it('should throw when no index is provided and no caret is set', () => {
      blocksAPI.insert({ type: 'paragraph' });

      expect(() => blocksAPI.delete()).toThrow('No block selected to delete');
    });
  });

  describe('move()', () => {
    it('should move a block from fromIndex to toIndex (forward)', () => {
      blocksAPI.insert({ type: 'a' });
      blocksAPI.insert({
        type: 'b',
        index: 1,
      });
      blocksAPI.insert({
        type: 'c',
        index: 2,
      });

      // Move block 0 ("a") to index 2
      blocksAPI.move({
        toIndex: 2,
        fromIndex: 0,
      });

      expect(model.serialized.blocks.map(b => b.name)).toEqual(['b', 'c', 'a']);
    });

    it('should move a block from fromIndex to toIndex (backward)', () => {
      blocksAPI.insert({ type: 'a' });
      blocksAPI.insert({
        type: 'b',
        index: 1,
      });
      blocksAPI.insert({
        type: 'c',
        index: 2,
      });

      blocksAPI.move({
        toIndex: 0,
        fromIndex: 2,
      });

      expect(model.serialized.blocks.map(b => b.name)).toEqual(['c', 'a', 'b']);
    });

    it('should not change anything when fromIndex equals toIndex', () => {
      blocksAPI.insert({ type: 'a' });
      blocksAPI.insert({
        type: 'b',
        index: 1,
      });

      blocksAPI.move({
        toIndex: 0,
        fromIndex: 0,
      });

      expect(model.serialized.blocks.map(b => b.name)).toEqual(['a', 'b']);
    });

    it('should throw when no fromIndex is provided and no caret is set', () => {
      blocksAPI.insert({ type: 'paragraph' });

      expect(() => blocksAPI.move({ toIndex: 0 })).toThrow('No block selected to move');
    });
  });

  describe('getBlocksCount()', () => {
    it('should return 0 for an empty document', () => {
      expect(blocksAPI.getBlocksCount()).toBe(0);
    });

    it('should return the correct count after insertions and deletions', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'paragraph' });

      expect(blocksAPI.getBlocksCount()).toBe(3);

      blocksAPI.delete({ block: 0 });

      expect(blocksAPI.getBlocksCount()).toBe(2);
    });
  });

  describe('getToolByIndex()', () => {
    it('should return the tool name of the block at that index', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'header' });

      expect(blocksAPI.getToolByIndex(1)).toBe('header');
    });

    it('should return undefined past the end of the document', () => {
      blocksAPI.insert({ type: 'paragraph' });

      expect(blocksAPI.getToolByIndex(1)).toBeUndefined();
    });

    it('should return undefined for a negative index', () => {
      blocksAPI.insert({ type: 'paragraph' });

      expect(blocksAPI.getToolByIndex(-1)).toBeUndefined();
    });

    it('should follow the block when it moves', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'header' });

      blocksAPI.move({
        toIndex: 0,
        fromIndex: 1,
      });

      expect(blocksAPI.getToolByIndex(0)).toBe('header');
    });
  });

  describe('render()', () => {
    it('should replace document content with the provided serialized data', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.render({
        identifier: 'new-doc',
        blocks: [
          {
            id: 'mock',
            name: 'header',
            data: {},
          },
        ],
        properties: {},
      });

      expect(model.length).toBe(1);
      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({ name: 'header' }));
    });

    it('should result in an empty document when empty blocks array is passed', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.render({
        identifier: 'empty-doc',
        blocks: [],
        properties: {},
      });

      expect(model.length).toBe(0);
    });
  });

  describe('clear()', () => {
    it('should remove all blocks from the document', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.insert({
        type: 'header',
        index: 1,
      });
      blocksAPI.insert({
        type: 'list',
        index: 2,
      });

      blocksAPI.clear();

      expect(model.length).toBe(0);
      expect(model.serialized.blocks).toEqual([]);
    });

    it('should be safe to call on an already empty document', () => {
      blocksAPI.clear();

      expect(model.length).toBe(0);
    });
  });

  describe('model events', () => {
    it('should emit BlockAddedEvent on model when insert is called', () => {
      const handler = jest.fn();

      model.addEventListener(EventType.Changed, handler);

      blocksAPI.insert({ type: 'paragraph' });

      expect(handler).toHaveBeenCalled();

      expect(handler).toHaveBeenCalledWith(expect.any(BlockAddedEvent));
    });

    it('should emit BlockRemovedEvent on model when delete is called', async () => {
      blocksAPI.insert({ type: 'paragraph' });

      const handler = jest.fn();

      model.addEventListener(EventType.Changed, handler);

      blocksAPI.delete({ block: 0 });

      await Promise.resolve(); // flush queueMicrotask used by removeBlock

      expect(handler).toHaveBeenCalledWith(expect.any(BlockRemovedEvent));
    });
  });

  describe('split()', () => {
    /**
     * Helper to override the blockTools.get mock on the ToolsManager instance.
     * @param getImpl - replacement function for blockTools.get
     */
    function overrideBlockToolsGet(getImpl: (name: string) => unknown): void {
      const results = jest.mocked(ToolsManager).mock.results;
      /**
       * Mock might be created several times, so we need the latest
       */
      const currentToolsManager = results[results.length - 1].value as ToolsManager;

      // @ts-expect-error - override mock implementation
      currentToolsManager.blockTools.get = jest.fn(getImpl);
    }

    it('should split a block when the tool has canBeSplit = true', () => {
      model.addBlock(USER_ID, {
        name: 'paragraph',
        data: {
          text: {
            $t: 't',
            value: 'Hello World',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      });

      // Original block remains, a new block is appended after it
      expect(model.length).toBe(2);
    });

    it('should split at the end of a block and insert an empty block when canBeSplit = true', () => {
      model.addBlock(USER_ID, {
        name: 'paragraph',
        data: {
          text: {
            $t: 't',
            value: 'Hello',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      });

      expect(model.length).toBe(2);
    });

    it('should use default block and importTextContent when the tool has canBeSplit = false', () => {
      model.addBlock(USER_ID, {
        name: 'header',
        data: {
          text: {
            $t: 't',
            value: 'Hello World',
            fragments: [],
          },
        },
      }, 0);

      const paragraphTool = {
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn((_value: string, fragments: unknown[]) => ({
          text: {
            $t: 't',
            value: _value,
            fragments,
          },
        })),
        create: jest.fn(),
      };

      overrideBlockToolsGet((name: string) =>
        name === 'header'
          ? {
              name: 'header',
              options: { canBeSplit: false },
              importTextContent: jest.fn(),
              create: jest.fn(),
            }
          : paragraphTool
      );

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      });

      expect(model.length).toBe(2);
      expect(model.serialized.blocks[1]).toEqual(
        expect.objectContaining({ name: 'paragraph' })
      );
    });

    it('should throw when the data key is not found in the block', () => {
      model.addBlock(USER_ID, {
        name: 'paragraph',
        data: {
          text: {
            $t: 't',
            value: 'Hello',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      expect(() => blocksAPI.split({
        block: 0,
        key: 'nonexistent',
        offset: 0,
      })).toThrow(
        'Data key "nonexistent" not found in block content'
      );
    });

    it('canBeSplit = true: block with two flat inputs — should split first input and move second to new block', () => {
      model.addBlock(USER_ID, {
        name: 'quote',
        data: {
          text: {
            $t: 't',
            value: 'Hello World',
            fragments: [],
          },
          caption: {
            $t: 't',
            value: 'Author Name',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'quote',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      }); // split 'Hello World' at index 5 → 'Hello' | ' World'

      expect(model.length).toBe(2);

      const originalBlock = model.serialized.blocks[0];
      const newBlock = model.serialized.blocks[1];

      // Original block: text truncated; caption removed
      expect(originalBlock.data.text).toEqual(
        expect.objectContaining({ value: 'Hello' })
      );
      expect(originalBlock.data.caption).toBeUndefined();

      // New block carries remainder of text and the full caption
      expect(newBlock.name).toBe('quote');
      expect(newBlock.data.text).toEqual(
        expect.objectContaining({ value: ' World' })
      );
      expect(newBlock.data.caption).toEqual(
        expect.objectContaining({ value: 'Author Name' })
      );
    });

    it('canBeSplit = true: block with two flat inputs — split at exact end of first input creates new block with only second input', () => {
      model.addBlock(USER_ID, {
        name: 'quote',
        data: {
          text: {
            $t: 't',
            value: 'Hello',
            fragments: [],
          },
          caption: {
            $t: 't',
            value: 'Author',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'quote',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      }); // offset === 'Hello'.length

      expect(model.length).toBe(2);

      const originalBlock = model.serialized.blocks[0];
      const newBlock = model.serialized.blocks[1];

      // Original retains the complete first input; caption is removed
      expect(originalBlock.data.text).toEqual(
        expect.objectContaining({ value: 'Hello' })
      );
      expect(originalBlock.data.caption).toBeUndefined();

      // New block: empty text continuation + full caption
      expect(newBlock.data.text).toEqual(
        expect.objectContaining({ value: '' })
      );
      expect(newBlock.data.caption).toEqual(
        expect.objectContaining({ value: 'Author' })
      );
    });

    it('canBeSplit = true: block with two flat inputs — split at second (last) input only carries truncation to new block', () => {
      model.addBlock(USER_ID, {
        name: 'quote',
        data: {
          text: {
            $t: 't',
            value: 'Hello',
            fragments: [],
          },
          caption: {
            $t: 't',
            value: 'Caption Text',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'quote',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'caption',
        offset: 7,
      }); // split 'Caption Text' → 'Caption' | ' Text'

      expect(model.length).toBe(2);

      const originalBlock = model.serialized.blocks[0];
      const newBlock = model.serialized.blocks[1];

      // Original: first input untouched, caption truncated to 'Caption'
      expect(originalBlock.data.text).toEqual(
        expect.objectContaining({ value: 'Hello' })
      );
      expect(originalBlock.data.caption).toEqual(
        expect.objectContaining({ value: 'Caption' })
      );

      // New block: only the caption continuation (no text input since it was before the split)
      expect(newBlock.data.caption).toEqual(
        expect.objectContaining({ value: ' Text' })
      );
    });

    it('canBeSplit = true: block with two flat inputs — split at end of last input inserts empty same-type block', () => {
      model.addBlock(USER_ID, {
        name: 'quote',
        data: {
          text: {
            $t: 't',
            value: 'Hello',
            fragments: [],
          },
          caption: {
            $t: 't',
            value: 'Caption',
            fragments: [],
          },
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'quote',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'caption',
        offset: 7,
      }); // 7 === 'Caption'.length — end of last input

      // Only triggers the "end of last input" early-return when splitIndex === last && offset === length.
      // 'caption' is the second of two inputs (index 1), length is 7 — should add an empty block.
      expect(model.length).toBe(2);
      expect(model.serialized.blocks[1].name).toBe('quote');
    });

    it('canBeSplit = false: block with two flat inputs — default block receives merged text content', () => {
      model.addBlock(USER_ID, {
        name: 'header',
        data: {
          text: {
            $t: 't',
            value: 'Hello World',
            fragments: [],
          },
          subtitle: {
            $t: 't',
            value: 'Subtitle',
            fragments: [],
          },
        },
      }, 0);

      const paragraphTool = {
        name: 'paragraph',
        options: { canBeSplit: true },
        // importTextContent receives the merged text and returns block data
        importTextContent: jest.fn((value: string) => ({
          text: {
            $t: 't',
            value,
            fragments: [],
          },
        })),
        create: jest.fn(),
      };

      overrideBlockToolsGet((name: string) =>
        name === 'header'
          ? {
              name: 'header',
              options: { canBeSplit: false },
              importTextContent: jest.fn(),
              create: jest.fn(),
            }
          : paragraphTool
      );

      blocksAPI.split({
        block: 0,
        key: 'text',
        offset: 5,
      }); // split 'Hello World' → 'Hello' | ' World'

      expect(model.length).toBe(2);

      const newBlock = model.serialized.blocks[1];

      expect(newBlock.name).toBe('paragraph');
      // The merged text = ' World\n' + 'Subtitle\n' (real mergeTextNodes implementation)
      expect(newBlock.data.text).toEqual(
        expect.objectContaining({ value: expect.stringContaining(' World') })
      );
    });
  });

  describe('split() — block data with an array field', () => {
    /**
     * Helper to override the blockTools.get mock on the ToolsManager instance.
     * @param getImpl - replacement function for blockTools.get
     */
    function overrideBlockToolsGet(getImpl: (name: string) => unknown): void {
      const results = jest.mocked(ToolsManager).mock.results;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const currentToolsManager = results[results.length - 1].value as any;

      (currentToolsManager.blockTools as Record<string, unknown>).get = jest.fn(getImpl);
    }

    it('canBeSplit = true: single array item — splits text correctly across two blocks', () => {
      // Block has one list item whose text we want to split
      model.addBlock(USER_ID, {
        name: 'list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello World',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'list',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 5,
      }); // 'Hello World' → 'Hello' | ' World'

      expect(model.length).toBe(2);

      // Original block: first item text truncated to 'Hello'
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const originalItems = model.serialized.blocks[0].data.items as any[];

      expect(originalItems[0].text).toEqual(
        expect.objectContaining({ value: 'Hello' })
      );

      // New block: first item text has the remaining ' World'
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const newItems = model.serialized.blocks[1].data.items as any[];

      expect(newItems[0].text).toEqual(
        expect.objectContaining({ value: ' World' })
      );
    });

    it('canBeSplit = true: single array item — split at end of text inserts empty same-type block', () => {
      model.addBlock(USER_ID, {
        name: 'list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'list',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 5,
      }); // offset === 'Hello'.length → early-return path

      expect(model.length).toBe(2);
      expect(model.serialized.blocks[1].name).toBe('list');
      // The new block was created with empty data (early-return branch)
      expect(model.serialized.blocks[1].data).toEqual({});
    });

    it('canBeSplit = true: single array item — split at beginning creates original unchanged and new block with full text', () => {
      model.addBlock(USER_ID, {
        name: 'list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello World',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'list',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 0,
      }); // split at very beginning

      expect(model.length).toBe(2);

      // Original: removeText(userId, 0, 'items.0.text', 0) removes everything → empty
      expect(model.serialized.blocks[0].name).toEqual('list');

      // New block: full original text
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((model.serialized.blocks[1].data.items as any[])[0].text).toEqual(
        expect.objectContaining({ value: 'Hello World' })
      );
    });

    it('canBeSplit = false: two array items — new default block receives merged text from split point onwards', () => {
      // A non-splittable tool (e.g. a heading-like list) whose items text gets
      // merged into the default paragraph block.
      model.addBlock(USER_ID, {
        name: 'fancy-list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello World',
                fragments: [],
              },
            },
            {
              text: {
                $t: 't',
                value: 'Second Item',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      const paragraphTool = {
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn((value: string, _fragments: unknown[]) => ({
          text: {
            $t: 't',
            value,
            fragments: [],
          },
        })),
        create: jest.fn(),
      };

      overrideBlockToolsGet((name: string) =>
        name === 'fancy-list'
          ? {
              name: 'fancy-list',
              options: { canBeSplit: false },
              importTextContent: jest.fn(),
              create: jest.fn(),
            }
          : paragraphTool
      );

      // Split 'Hello World' at offset 5 → textAfter = ' World'
      // mergeTextNodes merges (' World\n', 'Second Item\n') → ' World\nSecond Item\n'
      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 5,
      });

      expect(model.length).toBe(2);

      const newBlock = model.serialized.blocks[1];

      expect(newBlock.name).toBe('paragraph');
      // importTextContent was called with the merged string ' World\nSecond Item\n'
      expect(paragraphTool.importTextContent).toHaveBeenCalledWith(
        expect.stringContaining(' World'),
        expect.any(Array)
      );
      expect(newBlock.data.text).toEqual(
        expect.objectContaining({ value: expect.stringContaining(' World') })
      );
    });

    it('canBeSplit = false: two array items — split at end of first item merges only second item text', () => {
      model.addBlock(USER_ID, {
        name: 'fancy-list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello',
                fragments: [],
              },
            },
            {
              text: {
                $t: 't',
                value: 'Second Item',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      const paragraphTool = {
        name: 'paragraph',
        options: { canBeSplit: true },
        importTextContent: jest.fn((value: string, _fragments: unknown[]) => ({
          text: {
            $t: 't',
            value,
            fragments: [],
          },
        })),
        create: jest.fn(),
      };

      overrideBlockToolsGet((name: string) =>
        name === 'fancy-list'
          ? {
              name: 'fancy-list',
              options: { canBeSplit: false },
              importTextContent: jest.fn(),
              create: jest.fn(),
            }
          : paragraphTool
      );

      // Split at end of first item (offset === 'Hello'.length = 5)
      // textAfter = '' (empty string), mergeTextNodes merges ('', 'Second Item\n')
      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 5,
      });

      expect(model.length).toBe(2);
      expect(model.serialized.blocks[1].name).toBe('paragraph');
      // The merged text should include 'Second Item' from the second array element
      expect(paragraphTool.importTextContent).toHaveBeenCalledWith(
        expect.stringContaining('Second Item'),
        expect.any(Array)
      );
    });

    it('canBeSplit = true: two array items, split at first — documents current behavior (split text overwritten by renumbering)', () => {
      model.addBlock(USER_ID, {
        name: 'list',
        data: {
          items: [
            {
              text: {
                $t: 't',
                value: 'Hello World', // split here at offset 5
                fragments: [],
              },
            },
            {
              text: {
                $t: 't',
                value: 'Second Item',
                fragments: [],
              },
            },
          ],
        },
      }, 0);

      overrideBlockToolsGet(() => ({
        name: 'list',
        options: { canBeSplit: true },
        importTextContent: jest.fn(),
        create: jest.fn(),
      }));

      blocksAPI.split({
        block: 0,
        key: 'items.0.text',
        offset: 5,
      });

      // A second block IS created even though the data distribution is imperfect.
      expect(model.length).toBe(2);

      // The original block retains items[0] truncated to 'Hello'.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((model.serialized.blocks[0].data.items as any[])[0].text).toEqual(
        expect.objectContaining({ value: 'Hello' })
      );

      expect(model.serialized.blocks[1].data.items as TextNodeSerialized[]).toEqual([
        {
          text: {
            value: ' World',
            fragments: [],
            $t: 't',
          },
        },
        {
          text: {
            value: 'Second Item',
            fragments: [],
            $t: 't',
          },
        },
      ]);
    });
  });

  // ---------- combined operations ----------

  describe('combined operations', () => {
    it('should handle a sequence of insert, move, delete, and clear', () => {
      blocksAPI.insert({ type: 'a' });
      blocksAPI.insert({
        type: 'b',
        index: 1,
      });
      blocksAPI.insert({
        type: 'c',
        index: 2,
      });
      expect(model.serialized.blocks.map(b => b.name)).toEqual(['a', 'b', 'c']);

      // Move c to front: c, a, b
      blocksAPI.move({
        toIndex: 0,
        fromIndex: 2,
      });
      expect(model.serialized.blocks.map(b => b.name)).toEqual(['c', 'a', 'b']);

      // Delete middle block (a): c, b
      blocksAPI.delete({ block: 1 });
      expect(model.serialized.blocks.map(b => b.name)).toEqual(['c', 'b']);

      // Insert d at index 1: c, d, b
      blocksAPI.insert({
        type: 'd',
        index: 1,
      });
      expect(model.serialized.blocks.map(b => b.name)).toEqual(['c', 'd', 'b']);

      // Clear everything
      blocksAPI.clear();
      expect(model.length).toBe(0);
    });

    it('should support render after clear and then further mutations', () => {
      blocksAPI.insert({ type: 'paragraph' });
      blocksAPI.clear();

      blocksAPI.render({
        identifier: 'doc-2',
        blocks: [
          {
            id: 'mock-header',
            name: 'header',
            data: {},
          },
          {
            id: 'mock-list',
            name: 'list',
            data: {},
          },
        ],
        properties: {},
      });

      expect(model.length).toBe(2);

      blocksAPI.delete({ block: 0 });

      expect(model.length).toBe(1);
      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({ name: 'list' }));
    });
  });

  describe('plugin data', () => {
    it('should insert a block carrying both tool data and plugin data', () => {
      blocksAPI.insert({
        type: 'paragraph',
        data: { text: 'Alpha' },
        plugins: { anchors: { id: 'intro' } },
      });

      expect(model.serialized.blocks[0]).toEqual(expect.objectContaining({
        name: 'paragraph',
        data: expect.objectContaining({ text: 'Alpha' }),
        plugins: { anchors: { id: 'intro' } },
      }));
    });

    it('should return undefined for a plugin that stores nothing on the block', () => {
      blocksAPI.insert({ type: 'paragraph' });

      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toBeUndefined();
    });

    it('should write and read plugin data by block index', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
      });

      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toEqual({ id: 'intro' });
    });

    it('should write and read plugin data by block id', () => {
      blocksAPI.insert({ type: 'paragraph' });

      const blockId = blocksAPI.getIdByIndex(0)!;

      blocksAPI.updatePluginData({
        block: blockId,
        plugin: 'anchors',
        data: { id: 'intro' },
      });

      expect(blocksAPI.getPluginData({
        block: blockId,
        plugin: 'anchors',
      })).toEqual({ id: 'intro' });
    });

    it('should return undefined once the last key of an entry is removed', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
      });
      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: undefined },
      });

      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toBeUndefined();
    });

    it('should return undefined for a plugin name that Object.prototype also answers to', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
      });

      /**
       * The serialized plugins map is an ordinary object, so indexing it directly hands back
       * the inherited member for a plugin that stores nothing -- a function, where the caller
       * is told to expect data or undefined
       */
      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'toString',
      })).toBeUndefined();
      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'constructor',
      })).toBeUndefined();
    });

    it('should hand back plugin data the caller can change without touching the document', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
      });

      const data = blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      }) as Record<string, unknown>;

      data.id = 'changed';

      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toEqual({ id: 'intro' });
    });

    it('should record a read-modify-write as a change', () => {
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
      });

      const data = blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      }) as Record<string, unknown>;

      const events: unknown[] = [];

      model.addEventListener(EventType.Changed, e => events.push(e));

      data.id = 'changed';
      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data,
      });

      /**
       * Reading, changing and writing back is the obvious way to use these two methods
       * together. Over a live record it changed the document and emitted nothing, so the edit
       * reached neither collaborators nor the undo stack
       */
      expect(events).toHaveLength(1);
      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toEqual({ id: 'changed' });
    });

    it('should attribute the change to the acting user', () => {
      blocksAPI.insert({ type: 'paragraph' });

      const events: unknown[] = [];

      model.addEventListener(EventType.Changed, e => events.push(e));

      blocksAPI.updatePluginData({
        block: 0,
        plugin: 'anchors',
        data: { id: 'intro' },
        userId: 'other-user',
      });

      expect(events[0]).toHaveProperty('detail.userId', 'other-user');
    });

    it('should throw for a block id that does not exist', () => {
      expect(() => blocksAPI.getPluginData({
        block: 'missing',
        plugin: 'anchors',
      })).toThrow('missing');
    });

    it('should expose tune data from a converted v2 document through getPluginData', () => {
      /**
       * The path a v2 document actually takes on boot: `composeDataFromVersion2` maps its `tunes`
       * onto `plugins`, and the model is initialized from the result. `level` is used instead of a
       * text field so the conversion needs no DOMParser, which this test environment lacks.
       */
      const { blocks } = composeDataFromVersion2({
        blocks: [
          {
            type: 'header',
            data: { level: 2 },
            tunes: {
              anchors: { id: 'intro' },
              alignment: 'left',
            },
          },
        ],
      } as OutputData);

      model.initializeDocument({ blocks });

      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'anchors',
      })).toEqual({ id: 'intro' });
      expect(blocksAPI.getPluginData({
        block: 0,
        plugin: 'alignment',
      })).toEqual({ value: 'left' });
    });

    it('should preserve plugin data when a block is moved', () => {
      blocksAPI.insert({
        type: 'paragraph',
        plugins: { anchors: { id: 'first' } },
      });
      blocksAPI.insert({ type: 'paragraph' });

      blocksAPI.move({
        fromIndex: 0,
        toIndex: 1,
      });

      expect(model.serialized.blocks[1]).toEqual(expect.objectContaining({
        plugins: { anchors: { id: 'first' } },
      }));
    });
  });

  describe('getTextKeys()', () => {
    /**
     * Builds a serialized text node without formatting
     * @param value - the string the node holds
     */
    const textNode = (value: string): TextNodeSerialized => ({
      [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
      value,
      fragments: [],
    } as TextNodeSerialized);

    it('should list text keys in the order of the block\'s data, including nested keys, for a block that has not rendered', () => {
      blocksAPI.insertMany({
        blocks: [
          {
            id: 'a',
            name: 'paragraph',
            data: {
              title: textNode('T'),
              items: [{ text: textNode('1') }],
              level: 2,
              text: textNode('B'),
            },
          },
          {
            id: 'd',
            name: 'delimiter',
            data: {},
          },
        ],
      });

      expect(blocksAPI.getTextKeys({ block: 'a' })).toEqual(['title', 'items.0.text', 'text']);
      expect(blocksAPI.getTextKeys({ block: 1 })).toEqual([]);
    });

    it('should throw for a block that does not exist', () => {
      expect(() => blocksAPI.getTextKeys({ block: 'nope' })).toThrow(/nope/);
    });
  });

  describe('merge()', () => {
    const text = (value: string, fragments: InlineFragment[] = []): TextNodeSerialized => ({
      [NODE_TYPE_HIDDEN_PROP]: BlockChildType.Text,
      value,
      fragments,
    } as TextNodeSerialized);
    const bold = (start: number, end: number): InlineFragment => ({
      tool: 'bold',
      range: [start, end],
    } as InlineFragment);
    const caretAt = (blockIndex: number, key: string, start: number, end = start): TextIndex => Index.text([
      {
        blockIndex,
        dataKey: createDataKey(key),
        textRange: [start, end],
      },
    ]);
    const caretSegments = (): unknown => (model.getCaret(USER_ID)?.index as TextIndex | null)?.segments;
    const blocks = (): MergedBlock[] =>
      model.serialized.blocks.map(({ id, name, data }) => ({
        id: id,
        name,
        data,
      }));

    beforeEach(() => {
      blocksAPI.insertMany({
        blocks: [
          {
            id: 'p1',
            name: 'paragraph',
            data: { text: text('First') },
          },
          {
            id: 'h',
            name: 'header',
            data: {
              text: text('Title', [bold(0, 5)]),
              level: 2,
            },
          },
          {
            id: 'p2',
            name: 'paragraph',
            data: { text: text(' end', [bold(1, 4)]) },
          },
          {
            id: 'd',
            name: 'delimiter',
            data: {},
          },
          {
            id: 'p3',
            name: 'paragraph',
            data: { text: text('Last') },
          },
          {
            id: 'p4',
            name: 'paragraph',
            data: { text: text('After') },
          },
        ],
      });
    });

    it('should merge a paragraph into a paragraph', () => {
      blocksAPI.merge({ block: 'p4' });

      expect(blocks()[blocks().length - 1]).toEqual({
        id: 'p3',
        name: 'paragraph',
        data: { text: text('LastAfter') },
      });
    });

    it('should merge a paragraph into a header, keeping formatting', () => {
      const junction = blocksAPI.merge({ block: 'p2' });

      expect(junction).toEqual({
        block: 'h',
        key: 'text',
        offset: 5,
      });
      expect(blocks()[1]).toEqual({
        id: 'h',
        name: 'header',
        data: {
          text: text('Title end', [bold(0, 5), bold(6, 9)]),
          level: 2,
        },
      });
    });

    it('should merge a header into a paragraph', () => {
      blocksAPI.merge({ block: 1 });

      expect(blocks()[0]).toEqual({
        id: 'p1',
        name: 'paragraph',
        data: { text: text('FirstTitle', [bold(5, 10)]) },
      });
    });

    it('should merge a range across blocks, one without text inputs, keeping formatting', () => {
      blocksAPI.merge({
        index: Index.text([
          {
            blockIndex: 2,
            dataKey: createDataKey('text'),
            textRange: [2, 4],
          },
          {
            blockIndex: 4,
            dataKey: createDataKey('text'),
            textRange: [0, 2],
          },
        ]),
      });

      expect(blocks().map(block => block.id)).toEqual(['p1', 'h', 'p2', 'p4']);
      expect(blocks()[2].data).toEqual({ text: text(' est', [bold(1, 2)]) });
    });

    it('should remove a range across blocks without joining its edge blocks', () => {
      model.createCaret(USER_ID, caretAt(5, 'text', 2));

      blocksAPI.removeRange({
        index: Index.text([
          {
            blockIndex: 2,
            dataKey: createDataKey('text'),
            textRange: [2, 4],
          },
          {
            blockIndex: 4,
            dataKey: createDataKey('text'),
            textRange: [0, 2],
          },
        ]),
      });

      expect(blocks().map(block => block.id)).toEqual(['p1', 'h', 'p2', 'p3', 'p4']);
      expect(blocks()[2].data).toEqual({ text: text(' e', [bold(1, 2)]) });
      expect(blocks()[3].data).toEqual({ text: text('st') });
      expect(caretSegments()).toEqual([{
        blockIndex: 4,
        dataKey: 'text',
        textRange: [2, 2],
      }]);
    });

    it('should return a junction from getTextKeys-compatible keys', () => {
      expect(blocksAPI.getTextKeys({ block: 'h' })).toEqual(['text']);
      expect(blocksAPI.getTextKeys({ block: 'd' })).toEqual([]);
    });

    describe('caret', () => {
      it('should keep a caret in an untouched block, re-resolving its index after a block before it is removed', () => {
        model.createCaret(USER_ID, caretAt(5, 'text', 2));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 4,
          dataKey: 'text',
          textRange: [2, 2],
        }]);
      });

      it('should keep a caret in an untouched block at a greater offset than the junction', () => {
        model.createCaret(USER_ID, caretAt(5, 'text', 5));

        blocksAPI.merge({
          index: Index.text([
            {
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [1, 5],
            },
            {
              blockIndex: 2,
              dataKey: createDataKey('text'),
              textRange: [0, 1],
            },
          ]),
        });

        expect(caretSegments()).toEqual([{
          blockIndex: 4,
          dataKey: 'text',
          textRange: [5, 5],
        }]);
      });

      it('should keep a caret in the first block before the junction', () => {
        model.createCaret(USER_ID, caretAt(1, 'text', 1, 3));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 1,
          dataKey: 'text',
          textRange: [1, 3],
        }]);
      });

      it('should move a caret in the second block to the junction', () => {
        model.createCaret(USER_ID, caretAt(2, 'text', 3));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 1,
          dataKey: 'text',
          textRange: [5, 5],
        }]);
      });

      it('should move a caret in a removed block to the junction', () => {
        model.createCaret(USER_ID, caretAt(4, 'text', 1));

        blocksAPI.merge({
          index: Index.text([
            {
              blockIndex: 2,
              dataKey: createDataKey('text'),
              textRange: [2, 4],
            },
            {
              blockIndex: 5,
              dataKey: createDataKey('text'),
              textRange: [0, 2],
            },
          ]),
        });

        expect(caretSegments()).toEqual([{
          blockIndex: 2,
          dataKey: 'text',
          textRange: [2, 2],
        }]);
      });

      it('should move a caret in removed content of the first block to the junction', () => {
        model.createCaret(USER_ID, caretAt(2, 'text', 3));

        blocksAPI.merge({
          index: Index.text([
            {
              blockIndex: 2,
              dataKey: createDataKey('text'),
              textRange: [1, 4],
            },
            {
              blockIndex: 4,
              dataKey: createDataKey('text'),
              textRange: [0, 1],
            },
          ]),
        });

        expect(caretSegments()).toEqual([{
          blockIndex: 2,
          dataKey: 'text',
          textRange: [1, 1],
        }]);
      });

      it('should move a caret in an empty first block that gives way to the junction in the kept block', () => {
        blocksAPI.insert({
          id: 'e',
          type: 'paragraph',
          data: { text: text('') },
          index: 6,
        });
        blocksAPI.insert({
          type: 'paragraph',
          data: { text: text('Tail') },
          index: 7,
        });
        model.createCaret(USER_ID, caretAt(6, 'text', 0));

        const junction = blocksAPI.merge({ block: 7 });

        expect(junction.offset).toBe(0);
        expect(caretSegments()).toEqual([{
          blockIndex: 6,
          dataKey: 'text',
          textRange: [0, 0],
        }]);
      });

      it('should keep a selection in the first block that ends at the junction', () => {
        model.createCaret(USER_ID, caretAt(1, 'text', 1, 5));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 1,
          dataKey: 'text',
          textRange: [1, 5],
        }]);
      });

      it('should move a selection spanning an untouched block and the second block to the junction', () => {
        model.createCaret(USER_ID, Index.text([
          {
            blockIndex: 0,
            dataKey: createDataKey('text'),
            textRange: [2, 5],
          },
          {
            blockIndex: 1,
            dataKey: createDataKey('text'),
            textRange: [0, 5],
          },
          {
            blockIndex: 2,
            dataKey: createDataKey('text'),
            textRange: [0, 2],
          },
        ]));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 1,
          dataKey: 'text',
          textRange: [5, 5],
        }]);
      });

      describe('with a first block of several inputs', () => {
        beforeEach(() => {
          blocksAPI.insertMany({
            blocks: [
              {
                id: 'm',
                name: 'paragraph',
                data: {
                  title: text('Title'),
                  text: text('Body'),
                  note: text('Note'),
                },
              },
              {
                id: 'n',
                name: 'paragraph',
                data: { text: text('Next') },
              },
            ],
          });
        });

        it('should keep a caret in an input before the one the range starts in', () => {
          model.createCaret(USER_ID, caretAt(6, 'title', 2));

          blocksAPI.merge({
            index: Index.text([
              {
                blockIndex: 6,
                dataKey: createDataKey('text'),
                textRange: [2, 4],
              },
              {
                blockIndex: 6,
                dataKey: createDataKey('note'),
                textRange: [0, 4],
              },
              {
                blockIndex: 7,
                dataKey: createDataKey('text'),
                textRange: [0, 1],
              },
            ]),
          });

          expect(caretSegments()).toEqual([{
            blockIndex: 6,
            dataKey: 'title',
            textRange: [2, 2],
          }]);
        });

        it('should move a caret in an input after the one the range starts in to the junction', () => {
          model.createCaret(USER_ID, caretAt(6, 'note', 1));

          blocksAPI.merge({
            index: Index.text([
              {
                blockIndex: 6,
                dataKey: createDataKey('text'),
                textRange: [2, 4],
              },
              {
                blockIndex: 6,
                dataKey: createDataKey('note'),
                textRange: [0, 4],
              },
              {
                blockIndex: 7,
                dataKey: createDataKey('text'),
                textRange: [0, 1],
              },
            ]),
          });

          expect(caretSegments()).toEqual([{
            blockIndex: 6,
            dataKey: 'text',
            textRange: [2, 2],
          }]);
        });
      });

      describe('when an empty first block gives way', () => {
        beforeEach(() => {
          blocksAPI.insertMany({
            blocks: [
              {
                id: 'e',
                name: 'paragraph',
                data: { text: text('') },
              },
              {
                id: 'x',
                name: 'paragraph',
                data: { text: text('Between') },
              },
              {
                id: 'k',
                name: 'paragraph',
                data: { text: text('Kept') },
              },
            ],
          });
        });

        it('should move a caret in the kept block to the junction', () => {
          model.createCaret(USER_ID, caretAt(8, 'text', 3));

          blocksAPI.merge({
            index: Index.text([
              {
                blockIndex: 6,
                dataKey: createDataKey('text'),
                textRange: [0, 0],
              },
              {
                blockIndex: 7,
                dataKey: createDataKey('text'),
                textRange: [0, 7],
              },
              {
                blockIndex: 8,
                dataKey: createDataKey('text'),
                textRange: [0, 1],
              },
            ]),
          });

          expect(caretSegments()).toEqual([{
            blockIndex: 6,
            dataKey: 'text',
            textRange: [0, 0],
          }]);
        });

        it('should move a caret in a removed block between to the junction', () => {
          model.createCaret(USER_ID, caretAt(7, 'text', 3));

          blocksAPI.merge({
            index: Index.text([
              {
                blockIndex: 6,
                dataKey: createDataKey('text'),
                textRange: [0, 0],
              },
              {
                blockIndex: 7,
                dataKey: createDataKey('text'),
                textRange: [0, 7],
              },
              {
                blockIndex: 8,
                dataKey: createDataKey('text'),
                textRange: [0, 1],
              },
            ]),
          });

          expect(caretSegments()).toEqual([{
            blockIndex: 6,
            dataKey: 'text',
            textRange: [0, 0],
          }]);
        });
      });

      it('should leave a caret pointing past the document untouched', () => {
        model.createCaret(USER_ID, caretAt(99, 'text', 1));

        blocksAPI.merge({ block: 'p2' });

        expect(caretSegments()).toEqual([{
          blockIndex: 99,
          dataKey: 'text',
          textRange: [1, 1],
        }]);
      });

      it('should leave a user without a caret without one', () => {
        blocksAPI.merge({ block: 'p2' });

        expect(model.getCaret(USER_ID)).toBeUndefined();
      });
    });
  });
});
