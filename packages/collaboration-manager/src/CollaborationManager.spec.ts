/* eslint-disable @typescript-eslint/no-magic-numbers */
import { createDataKey, createInlineToolData, createInlineToolName, createPluginDataName, EventType, Index } from '@editorjs/sdk';
import { EditorJSModel } from '@editorjs/model';
import { CoreEventType, type CoreConfig } from '@editorjs/sdk';
import { beforeAll, jest } from '@jest/globals';
import { BatchedOperation } from './BatchedOperation.js';
import { Operation, OperationType } from './Operation.js';
import { UndoRedoManager } from './UndoRedoManager.js';
import { createManager } from '../test/mocks/createManager.js';
import { OTClient } from './client/index.js';

const userId = 'user';
const remoteUserId = 'remote-user';
const documentId = 'document';

const config: CoreConfig = {
  userId,
  documentId: documentId,
};

const remoteConfig: CoreConfig = {
  userId: remoteUserId,
  documentId: documentId,
};

describe('CollaborationManager', () => {
  beforeAll(() => {
    jest.useFakeTimers();
  });

  describe('applyOperation', () => {
    it('should throw an error on unknown operation type', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;

      // @ts-expect-error - for test purposes
      expect(() => collaborationManager.applyOperation(new Operation('unknown', Index.block(0), 'hello'))).toThrow('Unknown operation type');
    });

    it('should add text on apply Insert Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 4],
      }]);
      const operation = new Operation(OperationType.Insert, index, {
        payload: 'test',
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'test',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should remove text on apply Remove Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'hel11lo',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [3, 5],
      }]);
      const operation = new Operation(OperationType.Delete, index, {
        payload: '11',
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should add Block on apply Insert Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.block(0);
      const operation = new Operation(OperationType.Insert, index, {
        payload: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'hello',
              $t: 't',
            },
          },
        }],
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should remove Block on apply Delete Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const block = {
        name: 'paragraph',
        data: {
          text: {
            value: 'hello',
            $t: 't',
          },
        },
      };

      model.initializeDocument({
        blocks: [block],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.block(0);
      const operation = new Operation(OperationType.Delete, index, {
        payload: [block],
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [],
        properties: {},
      });
    });

    it('should format text on apply Modify Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'Hello world',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 5],
      }]);
      const operation = new Operation(OperationType.Modify, index, {
        payload: {
          tool: 'bold',
        },
        prevPayload: null,
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'Hello world',
              fragments: [{
                tool: 'bold',
                range: [0, 5],
              }],
            },
          },
        })],
        properties: {},
      });
    });

    it('should not change the model when applying Neutral operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'hello',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 5],
      }]);
      const operation = new Operation(OperationType.Neutral, index, {
        payload: [],
      }, userId);

      const before = model.serialized;

      collaborationManager.applyOperation(operation);

      expect(model.serialized).toStrictEqual(before);
    });

    it('should apply every operation when applying BatchedOperation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const op1 = new Operation(
        OperationType.Insert,
        Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('text'),
          textRange: [0, 0],
        }]),
        { payload: 'a' },
        userId
      );
      const op2 = new Operation(
        OperationType.Insert,
        Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('text'),
          textRange: [1, 1],
        }]),
        { payload: 'b' },
        userId
      );
      const batch = new BatchedOperation(op1);

      batch.add(op2);

      collaborationManager.applyOperation(batch);

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'ab',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should unformat text on apply Modify Operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'Hello world',
              $t: 't',
              fragments: [{
                tool: 'bold',
                range: [0, 5],
              }],
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 3],
      }]);
      const operation = new Operation(OperationType.Modify, index, {
        payload: null,
        prevPayload: {
          tool: 'bold',
        },
      }, userId);

      collaborationManager.applyOperation(operation);
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'Hello world',
              fragments: [{
                tool: 'bold',
                range: [3, 5],
              }],
            },
          },
        })],
        properties: {},
      });
    });
  });

  describe('plugin data operations', () => {
    const pluginName = createPluginDataName('anchors');

    /**
     * Creates a model with one paragraph block
     */
    function createModel(): InstanceType<typeof EditorJSModel> {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {},
        }],
      });

      return model;
    }

    it('should turn a plugin data change into a Modify operation instead of logging an unknown event', () => {
      const model = createModel();
      const { manager } = createManager(config as Required<CoreConfig>, model);
      const transformSpy = jest.spyOn(UndoRedoManager.prototype, 'transformStacks');

      /**
       * A change by another user takes the remote path, where the operation built from the event
       * is handed to the undo/redo stacks — which is observable without a connected client.
       */
      model.updatePluginData('another-user', 0, pluginName, { visible: false });

      expect(transformSpy).toHaveBeenCalledTimes(1);

      const operation = transformSpy.mock.calls[0][0];

      expect(operation.type).toBe(OperationType.Modify);
      expect(operation.data).toEqual({
        payload: false,
        prevPayload: undefined,
      });
      expect(operation.index.serialize()).toContain('"k":"plugin"');

      transformSpy.mockRestore();
      manager.destroy();
    });

    it('should apply a remote plugin data operation to the model', () => {
      const model = createModel();
      const { manager } = createManager(config as Required<CoreConfig>, model);

      manager.applyOperation(new Operation(
        OperationType.Modify,
        Index.pluginData(0, pluginName, 'visible'),
        {
          payload: false,
          prevPayload: undefined,
        },
        'remote-user'
      ));

      expect(model.serialized.blocks[0].plugins?.[pluginName]).toEqual({ visible: false });

      manager.destroy();
    });
  });

  describe('undo logic', () => {
    beforeAll(() => {
      jest.useFakeTimers();
    });

    it('should invert Insert operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 4],
      }]);
      const operation = new Operation(OperationType.Insert, index, {
        payload: 'test',
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: '',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should invert Remove operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'hel11lo',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [3, 5],
      }]);
      const operation = new Operation(OperationType.Delete, index, {
        payload: '11',
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'hel11lo',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should revert only one operation if stack length is 1', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 4],
      }]);
      const operation = new Operation(OperationType.Insert, index, {
        payload: 'test',
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();
      collaborationManager.undo();
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: '',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should revert back to original state after undo and redo operations', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 4],
      }]);
      const operation = new Operation(OperationType.Insert, index, {
        payload: 'test',
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();
      collaborationManager.redo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'test',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should undo block insert', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.block(0);
      const operation = new Operation(OperationType.Insert, index, {
        payload: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'hello',
              $t: 't',
            },
          },
        }],
      }, userId);

      collaborationManager.applyOperation(operation);

      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [],
        properties: {},
      });
    });

    it('should undo text formatting', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'Hello world',
              $t: 't',
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 5],
      }]);
      const operation = new Operation(OperationType.Modify, index, {
        payload: {
          tool: 'bold',
        },
        prevPayload: null,
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'Hello world',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should undo text unformatting', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'Hello world',
              $t: 't',
              fragments: [{
                tool: 'bold',
                range: [0, 5],
              }],
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 3],
      }]);
      const operation = new Operation(OperationType.Modify, index, {
        payload: null,
        prevPayload: {
          tool: 'bold',
        },
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'Hello world',
              fragments: [{
                tool: 'bold',
                range: [0, 5],
              }],
            },
          },
        })],
        properties: {},
      });
    });

    it('should redo text unformatting', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: 'Hello world',
              $t: 't',
              fragments: [{
                tool: 'bold',
                range: [0, 5],
              }],
            },
          },
        }],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 3],
      }]);
      const operation = new Operation(OperationType.Modify, index, {
        payload: null,
        prevPayload: {
          tool: 'bold',
        },
      }, userId);

      collaborationManager.applyOperation(operation);
      collaborationManager.undo();
      collaborationManager.redo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'Hello world',
              fragments: [{
                tool: 'bold',
                range: [3, 5],
              }],
            },
          },
        })],
        properties: {},
      });
    });

    it('should undo block deletion', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const block = {
        name: 'paragraph',
        data: {
          text: {
            value: 'hello',
            $t: 't',
            fragments: [],
          },
        },
        plugins: {},
      };

      model.initializeDocument({
        blocks: [block],
      });
      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const index = Index.block(0);
      const operation = new Operation(OperationType.Delete, index, {
        payload: [block],
      }, userId);

      collaborationManager.applyOperation(operation);

      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining(block)],
        properties: {},
      });
    });
  });

  it('should undo the next operation', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });
    const block = {
      name: 'paragraph',
      data: {
        text: {
          value: 'hello',
          $t: 't',
          fragments: [],
        },
      },
      plugins: {},
    };

    model.initializeDocument({
      blocks: [block],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
    const index = Index.block(0);
    const operation = new Operation(OperationType.Delete, index, {
      payload: [block],
    }, userId);

    collaborationManager.applyOperation(operation);

    collaborationManager.undo();

    collaborationManager.applyOperation(operation);

    collaborationManager.undo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [expect.objectContaining(block)],
      properties: {},
    });
  });

  it('should undo after redo', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });
    const block = {
      name: 'paragraph',
      data: {
        text: {
          value: 'hello',
          $t: 't',
          fragments: [],
        },
      },
      plugins: {},
    };

    model.initializeDocument({
      blocks: [block],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
    const index = Index.block(0);
    const operation = new Operation(OperationType.Delete, index, {
      payload: [block],
    }, userId);

    collaborationManager.applyOperation(operation);

    collaborationManager.undo();
    collaborationManager.redo();
    collaborationManager.undo();

    /**
     * Here to kill the mutant when redo operations are added to the undo stack twice
     */
    collaborationManager.undo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [expect.objectContaining(block)],
      properties: {},
    });
  });

  it('should undo the next operation after redo', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });
    const block = {
      name: 'paragraph',
      data: {
        text: {
          value: 'hello',
          $t: 't',
          fragments: [],
        },
      },
      plugins: {},
    };

    model.initializeDocument({
      blocks: [block],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
    const index = Index.block(0);
    const operation = new Operation(OperationType.Delete, index, {
      payload: [block],
    }, userId);

    collaborationManager.applyOperation(operation);

    collaborationManager.undo();
    collaborationManager.redo();

    collaborationManager.applyOperation(
      new Operation(OperationType.Insert, index, {
        payload: [block],
      }, userId)
    );

    collaborationManager.undo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [],
      properties: {},
    });
  });

  it('should undo batch', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });

    model.initializeDocument({
      blocks: [{
        name: 'paragraph',
        data: {
          text: {
            value: '',
            $t: 't',
          },
        },
      }],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
    const index1 = Index.text([{
      blockIndex: 0,
      dataKey: createDataKey('text'),
      textRange: [0, 0],
    }]);
    const operation1 = new Operation(OperationType.Insert, index1, {
      payload: 't',
    }, userId);

    const index2 = index1.withTextRange([1, 1]);
    const operation2 = new Operation(OperationType.Insert, index2, {
      payload: 's',
    }, userId);

    collaborationManager.applyOperation(operation1);
    collaborationManager.applyOperation(operation2);

    collaborationManager.undo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [expect.objectContaining({
        name: 'paragraph',
        plugins: {},
        data: {
          text: {
            $t: 't',
            value: '',
            fragments: [],
          },
        },
      })],
      properties: {},
    });
  });

  it('should redo batch', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });

    model.initializeDocument({
      blocks: [{
        name: 'paragraph',
        data: {
          text: {
            value: '',
            $t: 't',
          },
        },
      }],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
    const index1 = Index.text([{
      blockIndex: 0,
      dataKey: createDataKey('text'),
      textRange: [0, 0],
    }]);
    const operation1 = new Operation(OperationType.Insert, index1, {
      payload: 't',
    }, userId);

    const index2 = index1.withTextRange([1, 1]);
    const operation2 = new Operation(OperationType.Insert, index2, {
      payload: 's',
    }, userId);

    collaborationManager.applyOperation(operation1);
    collaborationManager.applyOperation(operation2);

    collaborationManager.undo();
    collaborationManager.redo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [expect.objectContaining({
        name: 'paragraph',
        plugins: {},
        data: {
          text: {
            $t: 't',
            value: 'ts',
            fragments: [],
          },
        },
      })],
      properties: {},
    });
  });

  it('should not undo operations from not a current user', () => {
    const model = new EditorJSModel(userId, { identifier: documentId });

    model.initializeDocument({
      blocks: [{
        name: 'paragraph',
        data: {
          text: {
            value: '',
            $t: 't',
          },
        },
      }],
    });
    const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;

    model.insertText('another-user', 0, createDataKey('text'), 'hello', 0);

    collaborationManager.undo();

    expect(model.serialized).toStrictEqual({
      identifier: documentId,
      blocks: [expect.objectContaining({
        name: 'paragraph',
        plugins: {},
        data: {
          text: {
            $t: 't',
            value: 'hello',
            fragments: [],
          },
        },
      })],
      properties: {},
    });
  });

  describe('debounce', () => {
    it('should move the open batch to the undo stack after the debounce delay', () => {
      const putSpy = jest.spyOn(UndoRedoManager.prototype, 'put');

      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });
      createManager(config as Required<CoreConfig>, model);

      model.insertText(userId, 0, createDataKey('text'), 'a', 0);

      expect(putSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(500);

      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(putSpy.mock.calls[0][0]).toBeInstanceOf(BatchedOperation);

      putSpy.mockRestore();
    });
  });

  describe('remote operations', () => {
    it('should transform current batch when remote operation arrives', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;

      // Create local operation
      const localIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 4],
      }]);

      const localOp = new Operation(OperationType.Insert, localIndex, {
        payload: 'test',
      }, userId);

      collaborationManager.applyOperation(localOp);

      // Apply remote operation
      const remoteIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 5],
      }]);

      const remoteOp = new Operation(OperationType.Insert, remoteIndex, {
        payload: 'hello',
      }, 'other-user');

      collaborationManager.applyOperation(remoteOp);

      // Verify the operations were transformed correctly
      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'hellotest',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should transform undo stack when remote user edits arrive through model events', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;

      model.insertText(userId, 0, createDataKey('text'), 'world', 0);
      jest.advanceTimersByTime(500);

      model.insertText('remote-user', 0, createDataKey('text'), 'hello', 0);

      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should undo only local changes if remote user inserts inside of the local user char-by-char written text', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const remoteCollaborationManager = createManager(remoteConfig as Required<CoreConfig>, model).manager;

      // Char-by-char insert text 'hello' from local user
      const localText = 'hello';

      for (let i = 0; i < localText.length; i++) {
        const char = localText[i];

        const localIndex = Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('text'),
          textRange: [i, i],
        }]);

        const localOp = new Operation(OperationType.Insert, localIndex, {
          payload: char,
        }, userId);

        collaborationManager.applyOperation(localOp);
      }

      // Insert 'world' from remote user
      const remoteIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [2, 2],
      }]);

      const remoteOp = new Operation(OperationType.Insert, remoteIndex, {
        payload: 'world',
      }, remoteUserId);

      remoteCollaborationManager.applyOperation(remoteOp);

      // Undo should remove only local operations because local char-by-char batched insert is not extended by remote insert
      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'world',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should undo all changes if remote user inserts inside of the local user inserted text', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;
      const remoteCollaborationManager = createManager(remoteConfig as Required<CoreConfig>, model).manager;

      // Isert line 'hello' from local user
      const localIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 0],
      }]);

      const localOp = new Operation(OperationType.Insert, localIndex, {
        payload: 'hello',
      }, userId);

      // Create remote insert index
      const remoteIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [2, 2],
      }]);

      const remoteOp = new Operation(OperationType.Insert, remoteIndex, {
        payload: 'world',
      }, remoteUserId);

      collaborationManager.applyOperation(localOp);
      remoteCollaborationManager.applyOperation(remoteOp);

      // Undo should remove all of the text because local insert is extended by remote insert
      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: '',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });

    it('should clear current batch if not transformable with remote operation', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value: '',
              $t: 't',
            },
          },
        }],
      });

      const collaborationManager = createManager(config as Required<CoreConfig>, model).manager;

      // Create local delete operation
      const localIndex = Index.text([{
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [0, 0],
      }]);

      const localOp = new Operation(OperationType.Insert, localIndex, {
        payload: 'initial',
      }, userId);

      collaborationManager.applyOperation(localOp);

      // Apply conflicting remote operation
      model.removeText('other-user', 0, createDataKey('text'), 1, 7);

      // Verify the current batch was cleared by checking undo doesn't restore text
      collaborationManager.undo();

      expect(model.serialized).toStrictEqual({
        identifier: documentId,
        blocks: [expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: '',
              fragments: [],
            },
          },
        })],
        properties: {},
      });
    });
  });

  describe('undo and redo after remote edits', () => {
    const dataKey = createDataKey('text');

    /**
     * Creates an editor with one paragraph
     * @param value - initial text of the paragraph
     */
    const createEditor = (value: string): {
      model: EditorJSModel;
      manager: ReturnType<typeof createManager>['manager'];
      step: (edit: () => void) => void;
      type: (text: string, start: number) => void;
      text: () => string;
    } => {
      const model = new EditorJSModel(userId, { identifier: documentId });

      model.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              value,
              $t: 't',
            },
          },
        }],
      });

      return {
        model,
        manager: createManager(config as Required<CoreConfig>, model).manager,
        /**
         * Makes a local edit that ends up in its own undo step
         * @param edit - changes to make
         */
        step: (edit) => {
          edit();
          jest.advanceTimersByTime(500);
        },
        type: (text, start) => [...text].forEach((char, i) => model.insertText(userId, 0, dataKey, char, start + i)),
        text: () => model.getText(0, dataKey),
      };
    };

    it('should rebase older entries in the document they were recorded in, and redo them after another remote edit', () => {
      const { model, manager, step, text } = createEditor('');

      step(() => model.insertText(userId, 0, dataKey, 'a', 0));
      step(() => model.insertText(userId, 0, dataKey, 'b', 0));
      model.insertText(remoteUserId, 0, dataKey, 'R', 1);

      expect(text()).toBe('bRa');

      manager.undo();
      expect(text()).toBe('Ra');
      manager.undo();
      expect(text()).toBe('R');

      model.insertText(remoteUserId, 0, dataKey, 'S', 1);

      manager.redo();
      manager.redo();
      expect(text()).toBe('bRaS');
    });

    it('should keep characters restored by undoing a run of backspaces together', () => {
      const { model, manager, step, text } = createEditor('abcd');

      step(() => [2, 1, 0].forEach(start => model.removeText(userId, 0, dataKey, start, start + 1)));
      model.insertText(remoteUserId, 0, dataKey, 'Y', 0);

      manager.undo();

      expect(text()).toBe('abcYd');
    });

    it('should leave older entries unchanged when a remote edit is entirely inside of a newer one', () => {
      const { model, manager, step, text } = createEditor('abc');

      step(() => model.insertText(userId, 0, dataKey, 'x', 3));
      step(() => model.insertText(userId, 0, dataKey, 'hello', 0));
      model.removeText(remoteUserId, 0, dataKey, 1, 4);

      expect(text()).toBe('hoabcx');

      manager.undo();
      expect(text()).toBe('abcx');
      manager.undo();
      expect(text()).toBe('abc');
    });

    it.each([0, 1])('should undo the rest of a batch when a collaborator removed its character %i', (removed) => {
      const { model, manager, step, type, text } = createEditor('');

      step(() => type('ab', 0));
      model.removeText(remoteUserId, 0, dataKey, removed, removed + 1);

      manager.undo();

      expect(text()).toBe('');
    });

    it('should not undo formatting a collaborator has replaced', () => {
      const { model, manager, step } = createEditor('hello');
      const link = createInlineToolName('link');

      step(() => model.format(userId, 0, dataKey, link, 0, 5, createInlineToolData({ href: 'a.com' })));
      model.format(remoteUserId, 0, dataKey, link, 0, 5, createInlineToolData({ href: 'b.com' }));

      manager.undo();

      expect(model.getFragments(0, dataKey)).toEqual([
        expect.objectContaining({
          range: [0, 5],
          data: { href: 'b.com' },
        }),
      ]);
    });

    it('should undo only the part of formatting a collaborator has not replaced', () => {
      const { model, manager, step } = createEditor('hello world');
      const link = createInlineToolName('link');

      step(() => model.format(userId, 0, dataKey, link, 0, 8, createInlineToolData({ href: 'a.com' })));
      model.format(remoteUserId, 0, dataKey, link, 2, 5, createInlineToolData({ href: 'b.com' }));

      manager.undo();

      expect(model.getFragments(0, dataKey)).toEqual([
        expect.objectContaining({
          range: [2, 5],
          data: { href: 'b.com' },
        }),
      ]);
    });
  });

  describe('destroy', () => {
    it('should unsubscribe from model updates', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const removeModelListenerSpy = jest.spyOn(model, 'removeEventListener');
      const { manager } = createManager(config as Required<CoreConfig>, model);

      manager.destroy();

      expect(removeModelListenerSpy).toHaveBeenCalledWith(EventType.Changed, expect.any(Function));
    });

    it('should stop handling core undo and redo events', () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const { manager, eventBus } = createManager(config as Required<CoreConfig>, model);
      const undo = jest.spyOn(manager, 'undo');
      const redo = jest.spyOn(manager, 'redo');

      manager.destroy();

      const undoEvent = new CustomEvent(`core:${CoreEventType.Undo}`, { cancelable: true });
      const redoEvent = new CustomEvent(`core:${CoreEventType.Redo}`, { cancelable: true });

      eventBus.dispatchEvent(undoEvent);
      eventBus.dispatchEvent(redoEvent);

      expect(undo).not.toHaveBeenCalled();
      expect(redo).not.toHaveBeenCalled();
      expect(undoEvent.defaultPrevented).toBe(false);
      expect(redoEvent.defaultPrevented).toBe(false);
    });

    it('should not connect when the editor becomes ready after destroy', async () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const { manager, eventBus } = createManager({
        ...config,
        collaborationServer: 'ws://test-collab.invalid/document',
      } as Required<CoreConfig>, model);
      const connectSpy = jest.spyOn(OTClient.prototype, 'connectDocument');

      manager.destroy();
      eventBus.dispatchEvent(new CustomEvent(`core:${CoreEventType.Ready}`));
      await Promise.resolve();

      expect(connectSpy).not.toHaveBeenCalled();
      connectSpy.mockRestore();
    });

    it('should close ot client connection', async () => {
      const model = new EditorJSModel(userId, { identifier: documentId });
      const { manager, eventBus } = createManager({
        ...config,
        collaborationServer: 'ws://test-collab.invalid/document',
      } as Required<CoreConfig>, model);

      eventBus.dispatchEvent(new CustomEvent(`core:${CoreEventType.Ready}`));
      await Promise.resolve();

      const closeSpy = jest.spyOn(OTClient.prototype, 'close');

      manager.destroy();
      await Promise.resolve();

      expect(closeSpy).toHaveBeenCalledTimes(1);
      closeSpy.mockRestore();
    });
  });
});
