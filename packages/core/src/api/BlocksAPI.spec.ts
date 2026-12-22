/* eslint-disable @typescript-eslint/no-magic-numbers,@typescript-eslint/naming-convention */
import { jest } from '@jest/globals';

// Mock BlocksManager before importing BlocksAPI
jest.unstable_mockModule('../components/BlockManager', () => ({
  BlocksManager: jest.fn(() => ({
    clear: jest.fn(),
    render: jest.fn(),
    deleteBlock: jest.fn(),
    move: jest.fn(),
    insertMany: jest.fn(),
    insert: jest.fn(),
    getTextKeys: jest.fn(() => ['text']),
    blocksCount: 0,
  })),
}));

jest.unstable_mockModule('@editorjs/model', () => ({
  EditorJSModel: jest.fn(),
  createBlockId: jest.fn(id => id),
  createDataKey: jest.fn(key => key),
}));

const { BlocksManager } = await import('../components/BlockManager');
const { EditorJSModel } = await import('@editorjs/model');
const { BlocksAPI } = await import('./BlocksAPI.js');

import type { CoreConfigValidated } from '@editorjs/sdk';

describe('BlocksAPI', () => {
  const defaultBlock = 'paragraph';
  // @ts-expect-error - mock object, don't need to pass any arguments
  const blocksManager = new BlocksManager();
  const unusedMerger = {} as never;

  describe('.clear()', () => {
    it('should call blocksManager.clear', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.clear();

      expect(blocksManager.clear).toHaveBeenCalledTimes(1);
    });
  });

  describe('.render()', () => {
    it('should call blocksManager.render with provided document', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );
      const doc = {
        identifier: 'doc',
        blocks: [],
        properties: {},
      };

      api.render(doc);

      expect(blocksManager.render).toHaveBeenCalledWith(doc);
    });
  });

  describe('.delete()', () => {
    it('should pass explicit index to blocksManager.deleteBlock', () => {
      const api = new BlocksAPI(
        blocksManager,
        {
          defaultBlock,
          userId: 'userId',
        } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.delete({ block: 2 });

      expect(blocksManager.deleteBlock).toHaveBeenCalledWith(2, 'userId');
    });

    it('should pass undefined when index is omitted', () => {
      const api = new BlocksAPI(
        blocksManager,
        {
          defaultBlock,
          userId: 'userId',
        } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.delete();

      expect(blocksManager.deleteBlock).toHaveBeenCalledWith(undefined, 'userId');
    });
  });

  describe('.move()', () => {
    it('should call blocksManager.move with toIndex and fromIndex', () => {
      const api = new BlocksAPI(
        blocksManager,
        {
          defaultBlock,
          userId: 'userId',
        } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.move({
        toIndex: 3,
        fromIndex: 1,
      });

      expect(blocksManager.move).toHaveBeenCalledWith(3, 1, 'userId');
    });
  });

  describe('.getBlocksCount()', () => {
    it('should return blocksManager.blocksCount', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      // @ts-expect-error - need to assign a value to check the method
      blocksManager.blocksCount = 5;

      expect(api.getBlocksCount()).toBe(5);
    });
  });

  describe('.insertMany()', () => {
    it('should pass blocks and index to blocksManager.insertMany', () => {
      const api = new BlocksAPI(
        blocksManager,
        {
          defaultBlock,
          userId: 'userId',
        } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      const blocks = [{
        name: 'a',
        data: {},
      }];

      api.insertMany({
        blocks: blocks,
        index: 4,
      });

      expect(blocksManager.insertMany).toHaveBeenCalledWith(blocks, 4, 'userId');
    });

    it('should pass undefined index to blocksManager.insertMany when omitted', () => {
      const api = new BlocksAPI(
        blocksManager,
        {
          defaultBlock,
          userId: 'userId',
        } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      const blocks = [{
        name: 'a',
        data: {},
      }];

      api.insertMany({ blocks });

      expect(blocksManager.insertMany).toHaveBeenCalledWith(blocks, undefined, 'userId');
    });
  });

  describe('.insert()', () => {
    it('should use defaults and pass payload to blocksManager.insert', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.insert();

      expect(blocksManager.insert).toHaveBeenCalledWith({
        type: defaultBlock,
        data: {},
        index: undefined,
        replace: undefined,
        focus: undefined,
        plugins: undefined,
        userId: undefined,
      });
    });

    it('should pass provided params to blocksManager.insert and ignore compatibility args', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        new EditorJSModel('userId', { identifier: 'docId' }),
        unusedMerger
      );

      api.insert({
        type: 'header',
        data: { text: 'Title' },
        index: 2,
        focus: true,
        replace: true,
        id: 'id-1',
        plugins: undefined,
      });

      expect(blocksManager.insert).toHaveBeenCalledWith({
        type: 'header',
        data: { text: 'Title' },
        index: 2,
        replace: true,
        focus: true,
        plugins: undefined,
        userId: undefined,
      });
    });
  });

  describe('.merge()', () => {
    const junction = {
      block: 'a',
      key: 'text',
      offset: 3,
    };
    const blockMerger = {
      merge: jest.fn(() => junction),
    };
    const createApi = (): InstanceType<typeof BlocksAPI> => new BlocksAPI(
      blocksManager,
      {
        defaultBlock,
        userId: 'config-user',
      } as CoreConfigValidated,
      {} as InstanceType<typeof EditorJSModel>,
      blockMerger as never
    );

    it('should delegate the block form with the config user id and return the junction', () => {
      const result = createApi().merge({ block: 'b' });

      expect(blockMerger.merge).toHaveBeenCalledWith({ block: 'b' }, 'config-user');
      expect(result).toEqual(junction);
    });

    it('should delegate the index form with an explicit user id', () => {
      const index = { kind: 'text' } as never;

      createApi().merge({
        index,
        userId: 'other',
      });

      expect(blockMerger.merge).toHaveBeenCalledWith({ index }, 'other');
    });
  });

  describe('.removeRange()', () => {
    const blockMerger = { removeRange: jest.fn() };
    const index = { kind: 'text' } as never;
    const createApi = (): InstanceType<typeof BlocksAPI> => new BlocksAPI(
      blocksManager,
      {
        defaultBlock,
        userId: 'config-user',
      } as CoreConfigValidated,
      {} as InstanceType<typeof EditorJSModel>,
      blockMerger as never
    );

    it('should delegate to blockMerger.removeRange with the config user id', () => {
      createApi().removeRange({ index });

      expect(blockMerger.removeRange).toHaveBeenCalledWith(index, 'config-user');
    });

    it('should pass an explicit user id', () => {
      createApi().removeRange({
        index,
        userId: 'other',
      });

      expect(blockMerger.removeRange).toHaveBeenCalledWith(index, 'other');
    });
  });

  describe('.getTextKeys()', () => {
    it('should delegate to blocksManager.getTextKeys', () => {
      const api = new BlocksAPI(
        blocksManager,
        { defaultBlock } as CoreConfigValidated,
        {} as InstanceType<typeof EditorJSModel>,
        unusedMerger
      );

      expect(api.getTextKeys({ block: 2 })).toEqual(['text']);
      expect(blocksManager.getTextKeys).toHaveBeenCalledWith(2);
    });
  });
});
