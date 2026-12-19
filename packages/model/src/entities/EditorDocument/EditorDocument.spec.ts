import { Index, PartialIndex } from '@editorjs/model-types';
import { EditorDocument } from './index.js';
import { createBlockId, type DataKey, type InlineToolData, type InlineToolName, type BlockToolName, type PluginDataName } from '@editorjs/model-types';
import { BlockNode } from '../BlockNode/index.js';
import { EventType } from '@editorjs/model-types';
import {
  BlockAddedEvent,
  BlockRemovedEvent,
  PropertyModifiedEvent,
  PluginDataModifiedEvent
} from '@editorjs/model-types';
import { EventAction } from '@editorjs/model-types';
import { describe, jest } from '@jest/globals';
import { BlockAlreadyExistsError } from './errors/BlockAlreadyExistsError.js';

jest.mock('../BlockNode');

/**
 * Creates an EditorDocument object with some blocks for tests.
 */
function createEditorDocumentWithSomeBlocks(): EditorDocument {
  const countOfBlocks = 3;

  const doc = new EditorDocument({
    identifier: 'document',
    properties: {
      readOnly: false,
    },
  });

  const blocks = new Array(countOfBlocks).fill(undefined)
    .map(() => ({
      name: 'header' as BlockToolName,
      data: {
        text: {
          $t: 't',
          value: 'some long text',
        },
      },
    }));

  doc.initialize({ blocks });

  return doc;
}

describe('EditorDocument', () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  describe('.initialize()', () => {
    it('should initalize the document', () => {
      const doc = new EditorDocument({
        identifier: 'document',
        properties: {
          readOnly: false,
        },
      });

      const blocks = [{
        name: 'header' as BlockToolName,
        data: {
          text: {
            $t: 't',
            value: 'some long text',
            fragments: [],
          },
        },
        plugins: {},
      }];

      doc.initialize({ blocks });

      expect(doc.serialized.blocks).toHaveLength(blocks.length);
    });

    it('should update the identifier if provided in document data', () => {
      const doc = new EditorDocument({
        identifier: 'document',
      });

      const newIdentifier = 'new-document-id';

      doc.initialize({
        identifier: newIdentifier,
        blocks: [],
      });

      expect(doc.identifier).toBe(newIdentifier);
    });

    it('should set properties if provided in document data', () => {
      const doc = new EditorDocument({
        identifier: 'document',
      });

      const properties = {
        readOnly: true,
        customProp: 'value',
      };

      doc.initialize({
        blocks: [],
        properties,
      });

      expect(doc.getProperty('readOnly')).toBe(true);
      expect(doc.getProperty('customProp')).toBe('value');
    });

    it('should clear the document before initialization', () => {
      const doc = new EditorDocument({
        identifier: 'document',
        properties: {
          readOnly: false,
        },
      });

      const blocks = [{
        name: 'header' as BlockToolName,
        data: {
          text: {
            $t: 't',
            value: 'some long text',
            fragments: [],
          },
        },
        plugins: {},
      }];

      doc.initialize({ blocks });

      blocks[0].data.text.value = 'another text';

      doc.initialize({ blocks });

      expect(doc.serialized.blocks).toHaveLength(1);
    });
  });

  describe('.clear()', () => {
    it('should clear the document', () => {
      const doc = createEditorDocumentWithSomeBlocks();

      doc.clear();

      expect(doc.serialized.blocks).toHaveLength(0);
    });
  });

  describe('.length', () => {
    it('should return the number of blocks in the document', () => {
      // Arrange
      const blocksCount = 3;
      const document = new EditorDocument({
        identifier: 'document',
        properties: {
          readOnly: false,
        },
      });

      for (let i = 0; i < blocksCount; i++) {
        const blockData = {
          name: 'header' as BlockToolName,
        };

        document.addBlock(blockData);
      }

      // Act
      const actual = document.length;

      // Assert
      expect(actual)
        .toBe(blocksCount);
    });
  });

  describe('.children', () => {
    it('should return an array of the blocks of the document', () => {
      // Arrange
      const blocksCount = 3;
      const document = new EditorDocument({
        identifier: 'document',
        properties: {
          readOnly: false,
        },
      });

      for (let i = 0; i < blocksCount; i++) {
        const blockData = {
          name: 'header' as BlockToolName,
        };

        document.addBlock(blockData);
      }

      // Act
      const actual = document.children;

      // Assert
      expect(actual)
        .toHaveLength(blocksCount);

      actual.forEach((block) => {
        expect(block)
          .toBeInstanceOf(BlockNode);
      });
    });
  });

  describe('.addBlock()', () => {
    it('should add the block to the end of the document if index is not provided', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const lastBlockBeforeTest = document.getBlock(document.length - 1);
      const blockData = {
        name: 'header-last' as BlockToolName,
      };

      document.addBlock(blockData);

      const lastBlock = document.getBlock(document.length - 1);
      const blockBeforeAdded = document.getBlock(document.length - 2);

      expect(lastBlockBeforeTest)
        .not
        .toBe(lastBlock);
      expect(blockBeforeAdded)
        .toBe(lastBlockBeforeTest);
    });

    it('should add the block to the beginning of the document if index is 0', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const firstBlockBeforeTest = document.getBlock(0);
      const blockData = {
        name: 'header-0' as BlockToolName,
      };

      document.addBlock(blockData, 0);

      const firstBlock = document.getBlock(0);
      const blockAfterAdded = document.getBlock(1);

      expect(firstBlockBeforeTest)
        .not
        .toBe(firstBlock);
      expect(blockAfterAdded)
        .toBe(firstBlockBeforeTest);
    });

    it('should add the block to the specified index in the middle of the document', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const index = 1;
      const blockBeforeTest = document.getBlock(index);
      const blockData = {
        name: 'header-1a2b' as BlockToolName,
      };

      document.addBlock(blockData, index);

      const addedBlock = document.getBlock(index);
      const blockAfterAdded = document.getBlock(index + 1);

      expect(blockBeforeTest)
        .not
        .toBe(addedBlock);
      expect(blockBeforeTest)
        .toBe(blockAfterAdded);
    });

    it('should add the block to the end of the document if the index after the last element is passed', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const lastBlockBeforeTest = document.getBlock(document.length - 1);
      const blockData = {
        name: 'header-last' as BlockToolName,
      };

      document.addBlock(blockData, document.length);

      const lastBlock = document.getBlock(document.length - 1);
      const blockBeforeAdded = document.getBlock(document.length - 2);

      expect(lastBlockBeforeTest)
        .not
        .toBe(lastBlock);
      expect(blockBeforeAdded)
        .toBe(lastBlockBeforeTest);
    });

    it('should throw an error if index is less then 0', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();
      const blockData = {
        name: 'header' as BlockToolName,
      };

      // Act
      const action = (): void => document.addBlock(blockData, -1);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });

    it('should throw an error if index is greater then document length', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();
      const blockData = {
        name: 'header' as BlockToolName,
      };

      // Act
      const action = (): void => document.addBlock(blockData, document.length + 1);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });

    it('should throw BlockAlreadyExistsError when a block with the same id is added twice', () => {
      const document = new EditorDocument({ identifier: 'document' });
      const duplicateId = createBlockId('duplicate');

      jest.spyOn(BlockNode.prototype, 'id', 'get').mockReturnValue(duplicateId);

      document.addBlock({ name: 'header' as BlockToolName });

      expect(() => document.addBlock({ name: 'paragraph' as BlockToolName }))
        .toThrow(BlockAlreadyExistsError);
    });

    it('should emit BlockAddedEvent with block node data in details and block index', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const index = 1;
      const blockData = {
        id: createBlockId('test-block'),
        name: 'header-1a2b' as BlockToolName,
        data: {
          level: 1,
        },
      };

      let event: BlockAddedEvent | null = null;

      /**
       * As BlockNode class is mocked here, we need to implement the serialized getter (it returns undefined in the mock)
       */
      jest.spyOn(BlockNode.prototype, 'serialized', 'get').mockImplementation(() => blockData);

      document.addEventListener(EventType.Changed, e => event = e as BlockAddedEvent);

      document.addBlock(blockData, index);

      expect(event).toBeInstanceOf(BlockAddedEvent);
      expect(event).toHaveProperty('detail', expect.objectContaining({
        action: EventAction.Added,
        index: expect.objectContaining({ blockIndex: index }),
        data: blockData,
      }));
    });
  });

  describe('.removeBlock()', () => {
    it('should remove the block from the beginning of the document if index 0 is passed', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();
      const block = document.getBlock(0);

      // Act
      document.removeBlock(0);

      // Assert
      expect(document.getBlock(0))
        .not
        .toBe(block);
    });

    it('should remove the block from the specified index in the middle of the document', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();
      const block = document.getBlock(1);

      // Act
      document.removeBlock(1);

      // Assert
      expect(document.getBlock(1))
        .not
        .toBe(block);
    });

    it('should remove the block from the end of the document if the last index is passed', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();
      const documentLengthBeforeRemove = document.length;

      // Act
      document.removeBlock(document.length - 1);

      // Assert
      expect(document.length)
        .toBe(documentLengthBeforeRemove - 1);
    });

    it('should throw an error if index is less then 0', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();

      // Act
      const action = (): void => document.removeBlock(-1);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });

    it('should throw an error if index is greater then document length', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();

      // Act
      const action = (): void => document.removeBlock(document.length);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });

    it('should emit BlockRemovedEvent with block node data in details and block index', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const index = 1;

      const blockData = {
        id: createBlockId('test-block'),
        name: 'header' as BlockToolName,
        data: {
          level: 1,
        },
      };

      jest.spyOn(BlockNode.prototype, 'serialized', 'get').mockImplementation(() => blockData);

      let event: BlockRemovedEvent | null = null;

      document.addEventListener(EventType.Changed, e => event = e as BlockRemovedEvent);
      document.removeBlock(index);

      expect(event).toBeInstanceOf(BlockRemovedEvent);
      expect(event).toHaveProperty('detail', expect.objectContaining({
        action: EventAction.Removed,
        index: expect.objectContaining({ blockIndex: index }),
        data: blockData,
      }));
    });
  });

  describe('.getBlock()', () => {
    it('should return the block from the specific index', () => {
      const countOfBlocks = 5;
      const blocksData = [];
      const document = new EditorDocument({
        identifier: 'document',
      });

      for (let i = 0; i < countOfBlocks; i++) {
        const blockData = {
          name: (`header-${i}`) as BlockToolName,
        };

        document.addBlock(blockData);

        blocksData.push(blockData);
      }

      const index = 1;

      const block = document.getBlock(index);

      expect(block)
        .toBeInstanceOf(BlockNode);
    });

    it('should throw an error if index is less then 0', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();

      // Act
      const action = (): BlockNode => document.getBlock(-1);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });

    it('should throw an error if index is greater then document length', () => {
      // Arrange
      const document = createEditorDocumentWithSomeBlocks();

      // Act
      const action = (): BlockNode => document.getBlock(document.length);

      // Assert
      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.getBlockById()', () => {
    it('should return the BlockNode with the given id', () => {
      const document = new EditorDocument({ identifier: 'document' });
      const expectedId = createBlockId('find-me');

      jest.spyOn(BlockNode.prototype, 'id', 'get').mockReturnValue(expectedId);

      document.addBlock({ name: 'header' as BlockToolName });

      const found = document.getBlockById(expectedId);

      expect(found).toBeInstanceOf(BlockNode);
      expect(found!.id).toBe(expectedId);
    });

    it('should return undefined when id does not exist', () => {
      const document = createEditorDocumentWithSomeBlocks();

      const result = document.getBlockById(createBlockId('non-existent'));

      expect(result).toBeUndefined();
    });
  });

  describe('.getBlockIndexById()', () => {
    it('should return the correct index for an existing block id', () => {
      const document = new EditorDocument({ identifier: 'document' });
      const expectedId = createBlockId('my-block');

      jest.spyOn(BlockNode.prototype, 'id', 'get').mockReturnValue(expectedId);

      document.addBlock({ name: 'header' as BlockToolName });

      expect(document.getBlockIndexById(expectedId)).toBe(0);
    });

    it('should return -1 for a non-existent block id', () => {
      const document = createEditorDocumentWithSomeBlocks();

      expect(document.getBlockIndexById(createBlockId('does-not-exist'))).toBe(-1);
    });

    it('should throw an error when a string id is passed to a mutating method and the id does not exist', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const nonExistentId = createBlockId('ghost');

      expect(() => document.removeBlock(nonExistentId))
        .toThrow(`Block with id "${nonExistentId}" not found`);
    });
  });

  describe('.properties', () => {
    it('should return the properties of the document', () => {
      const properties = {
        readOnly: true,
      };

      const document = new EditorDocument({
        identifier: 'document',
        properties: {
          ...properties,
        },
      });

      expect(document.properties)
        .toEqual(properties);
    });
  });

  describe('.getProperty()', () => {
    it('should return the property by name', () => {
      const propertyName = 'readOnly';
      const expectedValue = true;
      const document = new EditorDocument({
        identifier: 'document',
        properties: {
          [propertyName]: expectedValue,
        },
      });

      const actualValue = document.getProperty<boolean>(propertyName);

      expect(actualValue)
        .toBe(expectedValue);
    });

    it('should return undefined if the property does not exist', () => {
      const propertyName = 'readOnly';
      const document = new EditorDocument({
        identifier: 'document',
        properties: {},
      });

      const actualValue = document.getProperty<boolean>(propertyName);

      expect(actualValue)
        .toBeUndefined();
    });
  });

  describe('.setProperty()', () => {
    it('should update the property with the specified name', () => {
      const propertyName = 'readOnly';
      const expectedValue = true;
      const document = new EditorDocument({
        identifier: 'document',
        properties: {
          [propertyName]: false,
        },
      });

      document.setProperty(propertyName, expectedValue);

      expect(document.properties[propertyName])
        .toBe(expectedValue);
    });

    it('should add the property if it does not exist', () => {
      const propertyName = 'readOnly';
      const expectedValue = true;
      const document = new EditorDocument({
        identifier: 'document',
        properties: {},
      });

      document.setProperty(propertyName, expectedValue);

      expect(document.properties[propertyName])
        .toBe(expectedValue);
    });

    it('should emit PropertyModifiedEvent with new and previous values in event data and property name in index', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const propertyName = 'readOnly';
      const value = true;
      const previous = document.getProperty(propertyName);

      let event: PropertyModifiedEvent | null = null;

      document.addEventListener(EventType.Changed, e => event = e as PropertyModifiedEvent);
      document.setProperty(propertyName, value);

      expect(event).toBeInstanceOf(PropertyModifiedEvent);
      expect(event).toHaveProperty('detail', expect.objectContaining({
        action: EventAction.Modified,
        index: expect.objectContaining({ propertyName: propertyName }),
        data: {
          value,
          previous,
        },
      }));
    });
  });

  describe('.createDataNode()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should call .createDataNode() method of the BlockNode at the specific index', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      blocksData.forEach((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'createDataNode')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b';
      const value = 'Some value';

      document.createDataNode(blockIndexToUpdate, dataKey, value);

      expect(document.getBlock(blockIndexToUpdate).createDataNode)
        .toHaveBeenCalledWith(dataKey, value);
    });

    it('should not call .createDataNode() method of other BlockNodes', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      const blockNodes = blocksData.map((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'createDataNode')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });

        return blockNode;
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b';
      const value = 'Some value';

      document.createDataNode(blockIndexToUpdate, dataKey, value);

      blockNodes.forEach((blockNode, index) => {
        if (index === blockIndexToUpdate) {
          return;
        }

        expect(blockNode.createDataNode)
          .not
          .toHaveBeenCalled();
      });
    });

    it('should throw an error if the index is out of bounds', () => {
      const document = new EditorDocument({
        identifier: 'document',
      });
      const blockIndexOutOfBound = document.length + 1;
      const dataKey = 'data-key-1a2b';
      const expectedValue = 'new value';

      const action = (): void => document.createDataNode(blockIndexOutOfBound, dataKey, expectedValue);

      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.getDataNode()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should call .getDataNode() method of the BlockNode at the specific index', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      blocksData.forEach((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'getDataNode')
          .mockImplementation(() => undefined);
      });

      const blockIndexToQuery = 1;
      const dataKey = 'data-key-1a2b';

      document.getDataNode(blockIndexToQuery, dataKey);

      expect(document.getBlock(blockIndexToQuery).getDataNode)
        .toHaveBeenCalledWith(dataKey);
    });

    it('should not call .getDataNode() method of other BlockNodes', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      const blockNodes = blocksData.map((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'getDataNode')
          .mockImplementation(() => undefined);

        return blockNode;
      });

      const blockIndexToQuery = 1;
      const dataKey = 'data-key-1a2b';

      document.getDataNode(blockIndexToQuery, dataKey);

      blockNodes.forEach((blockNode, index) => {
        if (index === blockIndexToQuery) {
          return;
        }

        expect(blockNode.getDataNode)
          .not
          .toHaveBeenCalled();
      });
    });

    it('should throw an error if the index is out of bounds', () => {
      const document = new EditorDocument({
        identifier: 'document',
      });
      const blockIndexOutOfBound = document.length + 1;
      const dataKey = 'data-key-1a2b';

      const action = (): void => {
        document.getDataNode(blockIndexOutOfBound, dataKey);
      };

      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.removeDataNode()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should call .removeDataNode() method of the BlockNode at the specific index', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      blocksData.forEach((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'removeDataNode')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b';

      document.removeDataNode(blockIndexToUpdate, dataKey);

      expect(document.getBlock(blockIndexToUpdate).removeDataNode)
        .toHaveBeenCalledWith(dataKey);
    });

    it('should not call .removeDataNode() method of other BlockNodes', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      const blockNodes = blocksData.map((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'removeDataNode')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });

        return blockNode;
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b';

      document.removeDataNode(blockIndexToUpdate, dataKey);

      blockNodes.forEach((blockNode, index) => {
        if (index === blockIndexToUpdate) {
          return;
        }

        expect(blockNode.removeDataNode)
          .not
          .toHaveBeenCalled();
      });
    });

    it('should throw an error if the index is out of bounds', () => {
      const document = new EditorDocument({
        identifier: 'document',
      });
      const blockIndexOutOfBound = document.length + 1;
      const dataKey = 'data-key-1a2b';

      const action = (): void => document.removeDataNode(blockIndexOutOfBound, dataKey);

      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.updateValue()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should call .updateValue() method of the BlockNode at the specific index', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      blocksData.forEach((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'updateValue')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b' as DataKey;
      const value = 'Some value';

      document.updateValue(blockIndexToUpdate, dataKey, value);

      expect(document.getBlock(blockIndexToUpdate).updateValue)
        .toHaveBeenCalledWith(dataKey, value);
    });

    it('should not call .updateValue() method of other BlockNodes', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      const blockNodes = blocksData.map((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'updateValue')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });

        return blockNode;
      });

      const blockIndexToUpdate = 1;
      const dataKey = 'data-key-1a2b' as DataKey;
      const value = 'Some value';

      document.updateValue(blockIndexToUpdate, dataKey, value);

      blockNodes.forEach((blockNode, index) => {
        if (index === blockIndexToUpdate) {
          return;
        }

        expect(blockNode.updateValue)
          .not
          .toHaveBeenCalled();
      });
    });

    it('should throw an error if the index is out of bounds', () => {
      const document = new EditorDocument({
        identifier: 'document',
      });
      const blockIndexOutOfBound = document.length + 1;
      const dataKey = 'data-key-1a2b' as DataKey;
      const expectedValue = 'new value';

      const action = (): void => document.updateValue(blockIndexOutOfBound, dataKey, expectedValue);

      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.updatePluginData()', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('should call .updatePluginData() method of the BlockNode at the specific index', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      blocksData.forEach((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'updatePluginData')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });
      });

      const blockIndexToUpdate = 1;
      const pluginName = 'blockFormatting' as PluginDataName;
      const updateData = {
        align: 'right',
      };

      document.updatePluginData(blockIndexToUpdate, pluginName, updateData);

      expect(document.getBlock(blockIndexToUpdate).updatePluginData)
        .toHaveBeenCalledWith(pluginName, updateData);
    });

    it('should not call .updatePluginData() method of other BlockNodes', () => {
      const blocksData = [
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
        {
          name: 'header' as BlockToolName,
          data: {},
        },
      ];
      const document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: blocksData });

      const blockNodes = blocksData.map((_, i) => {
        const blockNode = document.getBlock(i);

        jest
          .spyOn(blockNode, 'updatePluginData')
          // eslint-disable-next-line @typescript-eslint/no-empty-function -- mock of the method
          .mockImplementation(() => {
          });

        return blockNode;
      });

      const blockIndexToUpdate = 1;
      const pluginName = 'blockFormatting' as PluginDataName;
      const updateData = {
        align: 'right',
      };

      document.updatePluginData(blockIndexToUpdate, pluginName, updateData);

      blockNodes.forEach((blockNode, index) => {
        if (index === blockIndexToUpdate) {
          return;
        }

        expect(blockNode.updatePluginData)
          .not
          .toHaveBeenCalled();
      });
    });

    it('should throw an error if the index is out of bounds', () => {
      const document = new EditorDocument({
        identifier: 'document',
      });
      const blockIndexOutOfBound = document.length + 1;
      const pluginName = 'blockFormatting' as PluginDataName;
      const updateData = {
        align: 'right',
      };

      const action = (): void => document.updatePluginData(blockIndexOutOfBound, pluginName, updateData);

      expect(action)
        .toThrow('Index out of bounds');
    });
  });

  describe('.getText()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const text = 'Some text';
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'text' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: text,
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .getText() method of the BlockNode if index and data key are correct', () => {
      const spy = jest.spyOn(block, 'getText');

      document.getText(0, dataKey);

      expect(spy)
        .toHaveBeenCalledWith(dataKey);
    });

    it('should throw an error if index is out of bounds', () => {
      expect(() => document.getText(document.length + 1, dataKey))
        .toThrow('Index out of bounds');
    });
  });

  describe('.insertText()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const text = 'Some text';
    const blockIndex = 0;
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: text,
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .insertText() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'insertText');

      document.insertText(blockIndex, dataKey, text);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, text, undefined);
    });

    it('should pass start index to the .insertText() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'insertText');
      const start = 5;

      document.insertText(blockIndex, dataKey, text, start);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, text, start);
    });

    it('should throw an error if index is out of bounds', () => {
      expect(() => document.insertText(document.length + 1, dataKey, text))
        .toThrow('Index out of bounds');
    });
  });

  describe('.insertData()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const text = 'Some text';
    const blockIndex = 0;
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {},
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .insertText() method if text index provided', () => {
      const spy = jest.spyOn(document, 'insertText');
      const index = Index.text([{
        blockIndex,
        dataKey,
        textRange: [0, 0],
      }]);

      document.insertData(index, text);

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, text, 0);
    });

    it('should call .createDatNode() if data key index is provided', () => {
      const spy = jest.spyOn(document, 'createDataNode');
      const index = Index.data(blockIndex, dataKey);
      const value = {
        value: text,
        $t: 't',
      };

      document.insertData(index, value);

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, value);
    });

    it('should call .addBlock() if block index is provided', () => {
      const spy = jest.spyOn(document, 'addBlock');
      const index = Index.block(blockIndex);

      document.insertData(index, [block.serialized]);

      expect(spy)
        .toHaveBeenCalledWith(block.serialized, blockIndex);
    });

    it('should throw an error if index is not supported', () => {
      const index = Index.property('readOnly');

      expect(() => document.insertData(index, 'data'))
        .toThrow('Unsupported index');
    });
  });

  describe('.removeData()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const blockIndex = 0;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: 'Some text',
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });
    });

    it('should call .removeText() method if text index provided', () => {
      const spy = jest.spyOn(document, 'removeText');
      const rangeEnd = 5;
      const index = Index.text([{
        blockIndex,
        dataKey,
        textRange: [0, rangeEnd],
      }]);

      document.removeData(index, 'hello');

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, 0, rangeEnd);
    });

    it('should call .removeDatNode() if data key index is provided', () => {
      const spy = jest.spyOn(document, 'removeDataNode');
      const index = Index.data(blockIndex, dataKey);

      document.removeData(index, {});

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey);
    });

    it('should call .removeBlock() if block index is provided', () => {
      const spy = jest.spyOn(document, 'removeBlock');
      const index = Index.block(blockIndex);

      const blockData = {
        name: 'paragraph',
        data: { text: 'editor.js' },
      };

      document.removeData(index, [
        blockData,
      ]);

      expect(spy)
        .toHaveBeenCalledWith(blockIndex);
    });

    it('should throw an error if index is not supported', () => {
      const index = Index.property('readOnly');

      expect(() => document.removeData(index, 'data'))
        .toThrow('Unsupported index');
    });
  });

  describe('.modifyData()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const blockIndex = 0;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: 'Some text',
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });
    });

    it('should call .format() method if text index and modified value provided', () => {
      const spy = jest.spyOn(document, 'format');
      const rangeEnd = 5;
      const index = Index.text([{
        blockIndex,
        dataKey,
        textRange: [0, rangeEnd],
      }]);

      document.modifyData(index, {
        value: {
          tool: 'bold',
        },
        previous: null,
      });

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, 'bold', 0, rangeEnd, undefined);
    });

    it('should pass the modified value data to .format() method', () => {
      const spy = jest.spyOn(document, 'format');
      const rangeEnd = 5;
      const index = Index.text([{
        blockIndex,
        dataKey,
        textRange: [0, rangeEnd],
      }]);
      const data = { href: 'https://example.com' } as unknown as InlineToolData;

      document.modifyData(index, {
        value: {
          tool: 'link',
          data,
        },
        previous: null,
      });

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, 'link', 0, rangeEnd, data);
    });

    it('should call .unformat() method if text index and previous modified value provided', () => {
      const spy = jest.spyOn(document, 'unformat');
      const rangeEnd = 5;
      const index = Index.text([{
        blockIndex,
        dataKey,
        textRange: [0, rangeEnd],
      }]);

      document.modifyData(index, {
        previous: {
          tool: 'bold',
        },
        value: null,
      });

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, dataKey, 'bold', 0, rangeEnd);
    });

    it('should call .updatePluginData() when a plugin data index is provided', () => {
      const spy = jest.spyOn(document, 'updatePluginData');
      const pluginName = 'anchors' as PluginDataName;
      const index = Index.pluginData(blockIndex, pluginName, 'id');

      document.modifyData(index, {
        value: 'intro',
        previous: undefined,
      });

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, pluginName, { id: 'intro' });
    });

    it('should apply the removal of a plugin data key when the new value is undefined', () => {
      const spy = jest.spyOn(document, 'updatePluginData');
      const pluginName = 'anchors' as PluginDataName;
      const index = Index.pluginData(blockIndex, pluginName, 'id');

      document.modifyData(index, {
        value: undefined,
        previous: 'intro',
      });

      expect(spy)
        .toHaveBeenCalledWith(blockIndex, pluginName, { id: undefined });
    });
  });

  describe('.removeText()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const blockIndex = 0;
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: 'some long text',
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .removeText() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'removeText');

      document.removeText(blockIndex, dataKey);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, undefined, undefined);
    });

    it('should pass start index to the .removeText() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'removeText');
      const start = 5;

      document.removeText(blockIndex, dataKey, start);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, start, undefined);
    });

    it('should pass end index to the .removeText() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'removeText');
      const start = 5;
      const end = 10;

      document.removeText(blockIndex, dataKey, start, end);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, start, end);
    });

    it('should throw an error if index is out of bounds', () => {
      expect(() => document.removeText(document.length + 1, dataKey))
        .toThrow('Index out of bounds');
    });
  });

  describe('.format()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const blockIndex = 0;
    const tool = 'bold' as InlineToolName;
    const start = 5;
    const end = 10;
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: 'some long text',
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .format() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'format');

      document.format(blockIndex, dataKey, tool, start, end);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, tool, start, end, undefined);
    });

    it('should pass data to the .format() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'format');
      const data = {} as InlineToolData;

      document.format(blockIndex, dataKey, tool, start, end, data);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, tool, start, end, data);
    });

    it('should throw an error if index is out of bounds', () => {
      expect(() => document.format(document.length + 1, dataKey, tool, start, end))
        .toThrow('Index out of bounds');
    });
  });

  describe('.unformat()', () => {
    let document: EditorDocument;
    const dataKey = 'text' as DataKey;
    const blockIndex = 0;
    const tool = 'bold' as InlineToolName;
    const start = 5;
    const end = 10;
    let block: BlockNode;

    beforeEach(() => {
      const blockData = {
        name: 'header' as BlockToolName,
        data: {
          [dataKey]: {
            $t: 't',
            value: 'some long text',
          },
        },
      };

      document = new EditorDocument({
        identifier: 'document',
      });

      document.initialize({ blocks: [blockData] });

      block = document.getBlock(0);
    });

    it('should call .unformat() method of the BlockNode', () => {
      const spy = jest.spyOn(block, 'unformat');

      document.unformat(blockIndex, dataKey, tool, start, end);

      expect(spy)
        .toHaveBeenCalledWith(dataKey, tool, start, end);
    });

    it('should throw an error if index is out of bounds', () => {
      expect(() => document.unformat(document.length + 1, dataKey, tool, start, end))
        .toThrow('Index out of bounds');
    });
  });

  describe('.serialized', () => {
    beforeEach(() => {
      jest.restoreAllMocks();
    });

    it('should call .serialized property of the BlockNodes', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const spy = jest.spyOn(BlockNode.prototype, 'serialized', 'get');

      document.serialized;

      expect(spy)
        .toHaveBeenCalledTimes(document.length);
    });

    it('should return document properties', () => {
      const properties = {
        readOnly: true,
      };
      const document = new EditorDocument({
        identifier: 'document',
        properties,
      });

      expect(document.serialized)
        .toHaveProperty('properties', properties);
    });
  });

  describe('working with BlockNode events', () => {
    let document: EditorDocument;
    let blockNode: BlockNode;
    const index = 0;

    beforeEach(() => {
      document = createEditorDocumentWithSomeBlocks();

      blockNode = document.getBlock(index);
    });

    it('should re-emit events from the BlockNode', () => {
      const handler = jest.fn();

      document.addEventListener(EventType.Changed, handler);

      const partial = new PartialIndex({
        pluginKey: 'value',
        pluginName: 'anchors' as PluginDataName,
      });

      blockNode.dispatchEvent(
        new PluginDataModifiedEvent(
          partial,
          {
            value: 'value',
            previous: 'previous',
          },
          'user'
        )
      );

      expect(handler)
        .toHaveBeenCalledWith(expect.any(PluginDataModifiedEvent));
    });

    it('should re-emit events from the BlockNode with updated index', () => {
      let event: PluginDataModifiedEvent | null = null;
      const handler = (e: Event): void => {
        event = e as PluginDataModifiedEvent;
      };

      document.addEventListener(EventType.Changed, handler);

      const partial = new PartialIndex({
        pluginKey: 'value',
        pluginName: 'anchors' as PluginDataName,
      });

      blockNode.dispatchEvent(
        new PluginDataModifiedEvent(
          partial,
          {
            value: 'value',
            previous: 'previous',
          },
          'user'
        )
      );

      expect(event)
        .toHaveProperty('detail.index', expect.objectContaining({
          pluginKey: 'value',
          pluginName: 'anchors',
          blockIndex: index,
        }));
    });

    it('should not emit Change event if ValueNode dispatched an event that is not a BaseDocumentEvent', () => {
      const handler = jest.fn();

      document.addEventListener(EventType.Changed, handler);

      blockNode.dispatchEvent(new Event(EventType.Changed));

      expect(handler)
        .not
        .toHaveBeenCalled();
    });
  });

  describe('.getFragments()', () => {
    it('should call BlockNode method with passed parameters', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const blockIndex = 1;
      const dataKey = 'text' as DataKey;
      const start = 5;
      const end = 10;
      const tool = 'bold' as InlineToolName;
      const spy = jest.spyOn(document.getBlock(blockIndex), 'getFragments');

      document.getFragments(blockIndex, dataKey, start, end, tool);

      expect(spy).toHaveBeenCalledWith(dataKey, start, end, tool);
    });
  });

  describe('.resolveBlockIndex()', () => {
    it('should return the number unchanged when a numeric index is passed', () => {
      const document = createEditorDocumentWithSomeBlocks();

      expect(document.resolveBlockIndex(1)).toBe(1);
    });

    it('should throw when the BlockId does not exist in the document', () => {
      const document = new EditorDocument({ identifier: 'doc' });

      expect(() => document.resolveBlockIndex(createBlockId('non-existent-id'))).toThrow(
        'Block with id "non-existent-id" not found'
      );
    });
  });

  describe('.getBlockTextContent()', () => {
    it('should call getTextContent on the correct block', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const blockIndex = 1;
      const block = document.getBlock(blockIndex);

      // Manually attach a mock since BlockNode is auto-mocked and getTextContent may not be pre-mocked
      (block as unknown as Record<string, unknown>).getTextContent = jest.fn(() => ({}));

      const spy = jest.spyOn(block as unknown as { getTextContent: () => unknown }, 'getTextContent');

      document.getBlockTextContent(blockIndex);

      expect(spy).toHaveBeenCalled();
    });

    it('should throw when the index is out of bounds', () => {
      const document = createEditorDocumentWithSomeBlocks();
      const outOfBoundsIndex = 100;

      expect(() => document.getBlockTextContent(outOfBoundsIndex)).toThrow();
    });
  });
});
