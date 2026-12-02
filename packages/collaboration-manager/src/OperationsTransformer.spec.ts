import type { BlockIndex, DocumentId, PluginDataIndex, TextIndex } from '@editorjs/sdk';
import { createDataKey, createPluginDataName, Index } from '@editorjs/sdk';
import { Operation, OperationType } from './Operation.js';
import { OperationsTransformer } from './OperationsTransformer.js';

/* eslint-disable @typescript-eslint/no-magic-numbers */
describe('OperationsTransformer', () => {
  let transformer: OperationsTransformer;

  beforeEach(() => {
    transformer = new OperationsTransformer();
  });

  describe('transform', () => {
    const dataIndex = (blockIndex: number, dataKey: ReturnType<typeof createDataKey>): Index =>
      Index.data(blockIndex, dataKey, 'doc1' as DocumentId);

    it('should not transform operations on different documents', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: 'test' },
        'user1',
        1
      );

      const againstOp = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc2' as DocumentId),
        { payload: 'test' },
        'user2',
        1
      );

      const result = transformer.transform(operation, againstOp);

      expect(result).toEqual(operation);
    });

    describe('Block operations transformation', () => {
      describe('Against block operations', () => {
        it('should increase block index when transforming against Insert operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(3);
        });

        it('should decrease block index when transforming against Delete operation before current block', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(1);
        });

        it('should return Neutral operation when transforming against Delete operation of the same block', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should not change block operation when against block operation is Modify', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(2, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            Index.block(1, 'doc1' as DocumentId),
            {
              payload: 'x',
              prevPayload: null,
            },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as BlockIndex).blockIndex).toBe(2);
        });
      });

      describe('Against text operations', () => {
        it('should not transform block operation against text operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [0, 1],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'a' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });

      describe('Against data operations', () => {
        it('should not change block operation when against operation is data operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.block(1, 'doc1' as DocumentId),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, createDataKey('valueA')),
            {
              payload: { x: true },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });
    });

    describe('Text operations transformation', () => {
      describe('against data operations', () => {
        it('should not change text operation when against data op is on the same block', () => {
          const textKey = createDataKey('text');
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: textKey,
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            4
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, createDataKey('valueA')),
            {
              payload: { x: true },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });

      describe('Against text Insert operations', () => {
        it('should shift right text range when Insert is before current operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 2],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([8, 11]);
        });

        it('should extend text range when Insert is inside current operation range', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [4, 4],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([2, 11]);
        });
      });

      describe('Against text Delete operations', () => {
        it('should shift text range left when Delete is before current operation', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [8, 10],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([5, 7]);
        });

        it('should return Neutral operation when Delete fully covers current operation', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [3, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'test' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abcdef' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should apply Left intersection when delete removes the left part of the current range', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [8, 10],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'ab' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 9],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'xxxx' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([5, 6]);
        });

        it('should apply Right intersection when delete removes the right part of the current range', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [5, 8],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [7, 11],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abcd' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([5, 7]);
          expect(result.data.payload).toEqual('ab');
        });

        it('should shrink range when delete is strictly inside the current text range', () => {
          const operation = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [4, 14],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: { tool: 'bold' } },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Delete,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [6, 9],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect((result.index as TextIndex).textRange).toEqual([4, 11]);
        });
      });

      describe('Against text Modify operations', () => {
        it('should leave text operation unchanged when against operation is Modify', () => {
          const operation = new Operation(
            OperationType.Insert,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [2, 5],
              documentId: 'doc1' as DocumentId,
            }]),
            { payload: 'abc' },
            'user1',
            1
          );

          const againstOp = new Operation(
            OperationType.Modify,
            Index.text([{
              blockIndex: 1,
              dataKey: createDataKey('text'),
              textRange: [3, 4],
              documentId: 'doc1' as DocumentId,
            }]),
            {
              payload: { tool: 'bold' },
              prevPayload: null,
            },
            'user2',
            1
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(operation.type);
          expect((result.index as TextIndex).textRange).toEqual((operation.index as TextIndex).textRange);
          expect(result.data).toEqual(operation.data);
        });
      });
    });

    describe('Data operations transformation', () => {
      const dataKeyA = createDataKey('valueA');
      const dataKeyB = createDataKey('valueB');

      describe('Against data (value) operations', () => {
        it('should leave operation unchanged when against data op targets a different block', () => {
          const operation = new Operation(
            OperationType.Modify,
            dataIndex(2, dataKeyA),
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyA),
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });

        it('should leave operation unchanged when against data op targets a different data key', () => {
          const operation = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyA),
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            dataIndex(1, dataKeyB),
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });

        it('should return Neutral when same block and data key and against op has no revision', () => {
          const index = dataIndex(1, dataKeyA);
          const operation = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            undefined
          );

          const result = transformer.transform(operation, againstOp);

          expect(result.type).toBe(OperationType.Neutral);
        });

        it('should leave operation unchanged when same block and data key and against op has revision', () => {
          const index = dataIndex(1, dataKeyA);
          const operation = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 1 },
              prevPayload: null,
            },
            'user1',
            3
          );

          const againstOp = new Operation(
            OperationType.Modify,
            index,
            {
              payload: { n: 2 },
              prevPayload: null,
            },
            'user2',
            3
          );

          const result = transformer.transform(operation, againstOp);

          expect(result).toEqual(operation);
        });
      });
    });
  });

  describe('Plugin data operations transformation', () => {
    const pluginIndex = (blockIndex: number, key = 'id'): Index =>
      Index.pluginData(blockIndex, createPluginDataName('anchors'), key, 'doc1' as DocumentId);

    const pluginOp = (blockIndex: number, key = 'id'): Operation<OperationType.Modify> => new Operation(
      OperationType.Modify,
      pluginIndex(blockIndex, key),
      {
        payload: false,
        prevPayload: true,
      },
      'user1',
      1
    );

    it('should shift the block index when a block is inserted above', () => {
      const operation = pluginOp(2);
      const againstOp = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: [] },
        'user2',
        1
      );

      const result = transformer.transform(operation, againstOp);

      expect((result.index as PluginDataIndex).blockIndex).toBe(3);
      expect((result.index as PluginDataIndex).pluginName).toBe('anchors');
    });

    it('should become Neutral when its own block is removed', () => {
      const operation = pluginOp(2);
      const againstOp = new Operation(
        OperationType.Delete,
        Index.block(2, 'doc1' as DocumentId),
        { payload: [] },
        'user2',
        1
      );

      expect(transformer.transform(operation, againstOp).type).toBe(OperationType.Neutral);
    });

    /**
     * The divergence this guards against: the client holding the unsent write applies the
     * remote value, and its own operation is never echoed back to it, so nothing restores the
     * value the server ends up holding. The same rule covers data values already
     */
    it('should become Neutral against an unsent write to the same key', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(2),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      expect(unsentLocal.rev).toBeUndefined();
      expect(transformer.transform(incoming, unsentLocal).type).toBe(OperationType.Neutral);
    });

    it('should be applied over a write the server took before it', () => {
      const operation = pluginOp(2);
      const againstOp = pluginOp(2);

      const result = transformer.transform(operation, againstOp);

      expect(result.serialize()).toEqual(operation.serialize());
    });

    it('should not be transformed against an unsent write to another key of the same plugin', () => {
      const incoming = pluginOp(2, 'visible');
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(2, 'id'),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    it('should not be transformed against an unsent write to another plugin', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        Index.pluginData(2, createPluginDataName('spoiler'), 'id', 'doc1' as DocumentId),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    it('should not be transformed against an unsent write to the same key of another block', () => {
      const incoming = pluginOp(2);
      const unsentLocal = new Operation(
        OperationType.Modify,
        pluginIndex(3),
        {
          payload: true,
          prevPayload: false,
        },
        'user2'
      );

      const result = transformer.transform(incoming, unsentLocal);

      /**
       * Compared serialized, so this covers the index, the payloads, the user and the
       * revision. Asserting the type alone says only that the operation was not neutralised,
       * which is not what "not transformed" means
       */
      expect(result.serialize()).toEqual(incoming.serialize());
    });

    /**
     * Only a stack entry reaches the transformer with no revision of its own, and the operation it is transformed
     * against has already been applied -- so the entry describes a value the document has moved on from
     */
    describe('when the operation itself has no revision', () => {
      /**
       * A stack entry, as `CollaborationManager` builds it from a model event
       * @param key - plugin data key the entry writes to
       */
      const stackEntry = (key = 'id'): Operation<OperationType.Modify> => new Operation(
        OperationType.Modify,
        pluginIndex(2, key),
        {
          payload: false,
          prevPayload: true,
        },
        'user1'
      );

      it('should become Neutral against a numbered write to the same key', () => {
        const entry = stackEntry();

        expect(entry.rev).toBeUndefined();
        expect(transformer.transform(entry, pluginOp(2)).type).toBe(OperationType.Neutral);
      });

      /**
       * The remote operation is reconstructed from a model event too, so it carries no revision either -- which
       * is the shape the undo stack actually sees
       */
      it('should become Neutral against an unnumbered write to the same key', () => {
        const remote = new Operation(
          OperationType.Modify,
          pluginIndex(2),
          {
            payload: true,
            prevPayload: false,
          },
          'user2'
        );

        expect(transformer.transform(stackEntry(), remote).type).toBe(OperationType.Neutral);
      });

      it('should survive a write to another key of the same plugin', () => {
        const entry = stackEntry('visible');

        const result = transformer.transform(entry, pluginOp(2, 'id'));

        expect(result.serialize()).toEqual(entry.serialize());
      });
    });

    it('should transform a text operation against a plugin data operation without throwing', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.text([{
          blockIndex: 1,
          dataKey: createDataKey('text'),
          textRange: [0, 0],
          documentId: 'doc1' as DocumentId,
        }]),
        { payload: 'abc' },
        'user1',
        1
      );

      const result = transformer.transform(operation, pluginOp(1));

      expect(result.type).toBe(OperationType.Insert);
    });

    it('should transform a block operation against a plugin data operation without throwing', () => {
      const operation = new Operation(
        OperationType.Insert,
        Index.block(0, 'doc1' as DocumentId),
        { payload: [] },
        'user1',
        1
      );

      const result = transformer.transform(operation, pluginOp(0));

      expect(result.type).toBe(OperationType.Insert);
    });

    it('should invert a plugin data operation by swapping the payloads', () => {
      const inverted = pluginOp(2).inverse();

      expect(inverted.data).toEqual({
        payload: true,
        prevPayload: false,
      });
    });
  });
});
