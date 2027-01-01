import type { BlockIndex, DocumentId, TextIndex } from '@editorjs/sdk';
import { createDataKey, createPluginDataName, Index } from '@editorjs/sdk';
import { describe } from '@jest/globals';
import { Operation, OperationType } from './Operation.js';
import { UndoRedoManager } from './UndoRedoManager.js';

const userId = 'user';

/**
 * Helper function to create test operations
 * @param index - block index of the operation
 * @param text - text of the operation
 * @param type - type of the operation
 */
function createOperation(index: number, text: string, type: OperationType = OperationType.Insert): Operation {
  return new Operation(
    type,
    Index.block(index),
    {
      payload: [{
        name: 'paragraph',
        data: { text },
      }],
    },
    userId
  );
}

describe('UndoRedoManager', () => {
  it('should return inverted operation on undo', () => {
    const manager = new UndoRedoManager();

    const op = new Operation(
      OperationType.Insert,
      Index.block(0),
      {
        payload: [{
          name: 'paragraph',
          data: { text: 'editor.js' },
        }],
      },
      userId
    );

    manager.put(op);

    const invertedOp = manager.undo();

    expect(invertedOp).toEqual(op.inverse());
  });

  it('should return undefined on undo if there is no operations in stack', () => {
    const manager = new UndoRedoManager();

    expect(manager.undo()).toBeUndefined();
  });

  it('should return undefined on redo if there is no operations in stack', () => {
    const manager = new UndoRedoManager();

    expect(manager.redo()).toBeUndefined();
  });

  it('should return the original operation on redo', () => {
    const manager = new UndoRedoManager();

    const op = new Operation(
      OperationType.Insert,
      Index.block(0),
      {
        payload: [{
          name: 'paragraph',
          data: { text: 'editor.js' },
        }],
      },
      userId
    );

    manager.put(op);

    manager.undo();

    const result = manager.redo();

    expect(result).toEqual(op);
  });

  it('should flush the redo stack on put', () => {
    const manager = new UndoRedoManager();

    const op = new Operation(
      OperationType.Insert,
      Index.block(0),
      {
        payload: [{
          name: 'paragraph',
          data: { text: 'editor.js' },
        }],
      },
      userId
    );

    const newOp = new Operation(
      OperationType.Insert,
      Index.block(0),
      {
        payload: [{
          name: 'paragraph',
          data: { text: 'hello' },
        }],
      },
      userId
    );

    manager.put(op);
    manager.undo();
    manager.put(newOp);

    const result = manager.redo();

    expect(result).toBeUndefined();
  });

  describe('transform operations', () => {
    it('should transform undo stack operations', () => {
      const manager = new UndoRedoManager();

      manager.put(createOperation(0, 'first'));
      manager.put(createOperation(1, 'second'));

      manager.transformStacks(createOperation(0, 'transform'));

      expect((manager.undo()?.index as BlockIndex | undefined)?.blockIndex).toBe(2);
      expect((manager.undo()?.index as BlockIndex | undefined)?.blockIndex).toBe(1);
    });

    it('should handle empty stacks during transformation', () => {
      const manager = new UndoRedoManager();
      const transformingOp = createOperation(0, 'transform');

      // Should not throw when transforming empty stacks
      expect(() => {
        manager.transformStacks(transformingOp);
      }).not.toThrow();
    });

    it('should maintain correct operation order after transforming both stacks', () => {
      const manager = new UndoRedoManager();
      const op1 = createOperation(0, 'first');
      const op2 = createOperation(1, 'second');
      const op3 = createOperation(2, 'third');

      // Setup initial state
      manager.put(op1);
      manager.put(op2);
      manager.put(op3);

      // Move op3 and op2 to redo stack
      manager.undo(); // undo op3
      manager.undo(); // undo op2

      const transformingOp = createOperation(0, 'transform');

      manager.transformStacks(transformingOp);

      // Verify operations can be redone in correct order
      const redoOp1 = manager.redo();
      const redoOp2 = manager.redo();

      expect((redoOp1?.index as BlockIndex | undefined)?.blockIndex?.toString()).toBe('2'); // transformed op2
      expect((redoOp2?.index as BlockIndex | undefined)?.blockIndex?.toString()).toBe('3'); // transformed op3
    });

    it('should transform stacked text operations against a remote text insert', () => {
      const manager = new UndoRedoManager();
      const doc = 'doc' as DocumentId;

      const stacked = new Operation(
        OperationType.Insert,
        /* eslint-disable @typescript-eslint/no-magic-numbers */
        Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('text'),
          textRange: [2, 5],
          documentId: doc,
        }]),
        /* eslint-enable @typescript-eslint/no-magic-numbers */
        { payload: 'abc' },
        userId
      );

      manager.put(stacked);

      const remoteInsert = new Operation(
        OperationType.Insert,
        Index.text([{
          blockIndex: 0,
          dataKey: createDataKey('text'),
          textRange: [0, 0],
          documentId: doc,
        }]),
        { payload: 'xx' },
        'remote'
      );

      manager.transformStacks(remoteInsert);

      const undone = manager.undo();

      expect(undone?.type).toBe(OperationType.Delete);
      /* eslint-disable @typescript-eslint/no-magic-numbers */
      expect((undone?.index as TextIndex | undefined)?.textRange).toEqual([4, 7]);
      /* eslint-enable @typescript-eslint/no-magic-numbers */
    });

    /**
     * Stack entries carry no revision, and are transformed against operations the model has applied: an entry a
     * collaborator overwrote would write a value that is gone and delete theirs instead of undoing anything
     */
    it('should drop a plugin data entry a collaborator has overwritten', () => {
      const manager = new UndoRedoManager();
      const index = Index.pluginData(0, createPluginDataName('anchors'), 'color', 'doc' as DocumentId);

      manager.put(new Operation(
        OperationType.Modify,
        index,
        {
          payload: 'red',
          prevPayload: undefined,
        },
        userId
      ));

      manager.transformStacks(new Operation(
        OperationType.Modify,
        index,
        {
          payload: 'blue',
          prevPayload: 'red',
        },
        'remote'
      ));

      expect(manager.undo()).toBeUndefined();
    });

    it('should keep a plugin data entry for a key the collaborator did not touch', () => {
      const manager = new UndoRedoManager();
      const doc = 'doc' as DocumentId;

      manager.put(new Operation(
        OperationType.Modify,
        Index.pluginData(0, createPluginDataName('anchors'), 'color', doc),
        {
          payload: 'red',
          prevPayload: undefined,
        },
        userId
      ));

      manager.transformStacks(new Operation(
        OperationType.Modify,
        Index.pluginData(0, createPluginDataName('anchors'), 'label', doc),
        {
          payload: 'blue',
          prevPayload: undefined,
        },
        'remote'
      ));

      expect(manager.undo()?.type).toBe(OperationType.Modify);
    });

    it.each([
      ['plugin data', Index.pluginData(0, createPluginDataName('anchors'), 'color', 'doc' as DocumentId)],
      ['data', Index.data(0, createDataKey('color'), 'doc' as DocumentId)],
    ])('should drop every entry of a %s value a collaborator has overwritten', (_, index) => {
      const manager = new UndoRedoManager();
      const write = (payload: string, prevPayload: string | undefined, author: string): Operation => new Operation(
        OperationType.Modify,
        index,
        {
          payload,
          prevPayload,
        },
        author
      );

      manager.put(write('red', undefined, userId));
      manager.put(write('green', 'red', userId));

      manager.transformStacks(write('blue', 'green', 'remote'));

      expect(manager.undo()).toBeUndefined();
    });
  });
});
