/* eslint-disable @typescript-eslint/no-magic-numbers */
import { Operation, OperationType, type OperationTypeToData } from '@editorjs/collaboration-manager';
import { Index } from '@editorjs/sdk';
import { DocumentManager } from './DocumentManager.js';

// eslint-disable-next-line jsdoc/require-param
/**
 * Helper function to create an operation
 */
function createOperation<T extends OperationType>(
  type: T,
  index: string,
  data: OperationTypeToData<T>,
  userId: string | number,
  rev: number
): Operation<T> {
  return new Operation(
    type,
    Index.parse(index),
    data,
    userId,
    rev
  );
}

describe('DocumentManager', () => {
  it('should process consequential operations', async () => {
    const manager = new DocumentManager('document');

    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"block","b":0,"id":"0"}',
        {
          payload: [{
            name: 'paragraph',
            data: {
              text: {
                $t: 't',
                value: '',
                fragments: [],
              },
            },
          }],
        },
        'user',
        0
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        1
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        2
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        3
      )
    );

    expect(manager.currentModelState()).toEqual({
      identifier: 'document',
      blocks: [
        expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'AAA',
              fragments: [],
            },
          },
        }),
      ],
      properties: {},
    });
  });

  it('should process concurrent operations', async () => {
    const manager = new DocumentManager('document');

    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"block","b":0,"id":"0"}',
        {
          payload: [{
            name: 'paragraph',
            data: {
              text: {
                $t: 't',
                value: '',
                fragments: [],
              },
            },
          }],
        },
        'user',
        0
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        1
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'B' },
        'user',
        1
      )
    );

    expect(manager.currentModelState()).toEqual({
      identifier: 'document',
      blocks: [
        expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'AB',
              fragments: [],
            },
          },
        }),
      ],
      properties: {},
    });
  });

  it('should process older operations', async () => {
    const manager = new DocumentManager('document');

    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"block","b":0,"id":"0"}',
        {
          payload: [{
            name: 'paragraph',
            data: {
              text: {
                $t: 't',
                value: '',
                fragments: [],
              },
            },
          }],
        },
        'user',
        0
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        1
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        2
      )
    );
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'B' },
        'user',
        1
      )
    );

    expect(manager.currentModelState()).toEqual({
      identifier: 'document',
      blocks: [
        expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'AAB',
              fragments: [],
            },
          },
        }),
      ],
      properties: {},
    });
  });

  it('should correctly process async operations', async () => {
    const manager = new DocumentManager('document');

    void manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"block","b":0,"id":"0"}',
        {
          payload: [{
            name: 'paragraph',
            data: {
              text: {
                $t: 't',
                value: '',
                fragments: [],
              },
            },
          }],
        },
        'user',
        0
      )
    );
    void manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        1
      )
    );
    void manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        2
      )
    );
    /**
     * Waiting for the last operation so expect is executed after it is processed
     */
    await manager.process(
      createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"0"}',
        { payload: 'A' },
        'user',
        3
      )
    );

    expect(manager.currentModelState()).toEqual({
      identifier: 'document',
      blocks: [
        expect.objectContaining({
          name: 'paragraph',
          plugins: {},
          data: {
            text: {
              $t: 't',
              value: 'AAA',
              fragments: [],
            },
          },
        }),
      ],
      properties: {},
    });
  });

  describe('Neutral operations', () => {
    /**
     * Creates a manager of a document with the text `hello`
     */
    function createManager(): DocumentManager {
      const manager = new DocumentManager('document');

      manager.initializeDocument({
        blocks: [{
          name: 'paragraph',
          data: {
            text: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
          },
        }],
      });

      return manager;
    }

    /**
     * Returns the text of the document
     * @param manager - document manager
     */
    function textOf(manager: DocumentManager): string {
      return (manager.currentModelState().blocks[0].data.text as Record<'value', string>).value;
    }

    /**
     * Creates an operation deleting `ell`
     * @param userId - author of the operation
     */
    const deletion = (userId: string): Operation => createOperation(
      OperationType.Delete,
      '{"k":"text","b":0,"data":"text","r":[1,4],"id":"document"}',
      { payload: 'ell' },
      userId,
      0
    );

    it('should store an operation reduced to Neutral as a no-op and keep processing', async () => {
      const manager = createManager();

      const first = await manager.process(deletion('a'));
      const second = await manager.process(deletion('b'));

      expect(first?.type).toBe(OperationType.Delete);
      expect(second?.type).toBe(OperationType.Neutral);
      expect(second?.rev).toBe(1);
      expect(textOf(manager)).toBe('ho');
      expect(manager.currentRev).toBe(2);

      await manager.process(createOperation(
        OperationType.Insert,
        '{"k":"text","b":0,"data":"text","r":[5,5],"id":"document"}',
        { payload: '!' },
        'a',
        0
      ));

      expect(textOf(manager)).toBe('ho!');
    });

    it('should accept an operation that is Neutral on arrival', async () => {
      const manager = createManager();
      const processed = await manager.process(createOperation(
        OperationType.Neutral,
        '{"k":"text","b":0,"data":"text","r":[0,0],"id":"document"}',
        { payload: [] },
        'a',
        0
      ));

      expect(processed?.type).toBe(OperationType.Neutral);
      expect(manager.currentRev).toBe(1);
      expect(textOf(manager)).toBe('hello');
    });
  });

  it('should apply operations on data nodes', async () => {
    const manager = new DocumentManager('document');

    manager.initializeDocument({
      blocks: [{
        name: 'list',
        data: { items: [{ depth: 0 }] },
      }],
    });

    await manager.process(createOperation(OperationType.Insert, '{"k":"data","b":0,"data":"items.1","id":"document"}', { payload: [{ depth: 0 }] }, 'a', 0));
    await manager.process(createOperation(OperationType.Modify, '{"k":"data","b":0,"data":"items.1.depth","id":"document"}', {
      payload: 1,
      prevPayload: 0,
    }, 'a', 1));

    expect(manager.currentModelState().blocks[0].data).toEqual({ items: [{ depth: 0 }, { depth: 1 }] });

    await manager.process(createOperation(OperationType.Delete, '{"k":"data","b":0,"data":"items.0","id":"document"}', { payload: [{ depth: 0 }] }, 'a', 2));

    expect(manager.currentModelState().blocks[0].data).toEqual({ items: [{ depth: 1 }] });
  });

  describe('Operations which can\'t be applied', () => {
    let manager: DocumentManager;
    let consoleError: jest.SpyInstance;

    const textInsert = (blockIndex: number, key: string, position: number, userId: string, rev: number): Operation => createOperation(
      OperationType.Insert,
      `{"k":"text","b":${blockIndex},"data":"${key}","r":[${position},${position}],"id":"document"}`,
      { payload: '!' },
      userId,
      rev
    );

    beforeEach(() => {
      consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      manager = new DocumentManager('document');
      manager.initializeDocument({
        blocks: [{
          id: 'first',
          name: 'paragraph',
          data: {
            text: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
          },
        }],
      });
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    it('should reject the operation and process the next one', async () => {
      const results = await Promise.all([
        manager.process(textInsert(9, 'text', 0, 'a', 0)),
        manager.process(textInsert(0, 'text', 0, 'b', 0)),
      ]);

      expect(results).toEqual([null, expect.objectContaining({ rev: 0 })]);
      expect(manager.currentRev).toBe(1);
      expect(manager.currentModelState().blocks[0].data.text).toMatchObject({ value: '!hello' });
      expect(consoleError).toHaveBeenCalled();
    });

    it('should not keep a part of the operation', async () => {
      await manager.process(textInsert(0, 'text', 5, 'a', 0));

      const before = manager.currentModelState();
      const block = {
        name: 'paragraph',
        data: {},
      };

      /**
       * The first block is inserted before the second one fails
       */
      const result = await manager.process(createOperation(OperationType.Insert, '{"k":"block","b":0,"id":"document"}', {
        payload: [
          {
            ...block,
            id: 'new',
          },
          {
            ...block,
            id: 'first',
          },
        ],
      }, 'a', 1));

      expect(result).toBeNull();
      expect(manager.currentModelState()).toEqual(before);
      expect(manager.currentRev).toBe(1);
    });

    it('should not transform later operations against the rejected one', async () => {
      const existingBlock = {
        id: 'first',
        name: 'paragraph',
        data: {},
      };
      const rejected = await manager.process(createOperation(OperationType.Insert, '{"k":"block","b":0,"id":"document"}', { payload: [existingBlock] }, 'a', 0));
      const operation = textInsert(0, 'text', 1, 'b', 0);
      const processed = await manager.process(operation);

      expect(rejected).toBeNull();
      expect(processed?.index.serialize()).toBe(operation.index.serialize());
    });

    it.each(['title.url', 'depth.url'])('should reject data inside of a text or a value: %s', async (key) => {
      manager.initializeDocument({
        blocks: [{
          name: 'list',
          data: {
            title: {
              $t: 't',
              value: 'hello',
              fragments: [],
            },
            depth: 0,
          },
        }],
      });

      const before = manager.currentModelState();

      expect(await manager.process(createOperation(OperationType.Insert, `{"k":"data","b":0,"data":"${key}","id":"document"}`, { payload: ['a'] }, 'a', 0))).toBeNull();
      expect(manager.currentModelState()).toEqual(before);
      expect(manager.currentRev).toBe(0);
    });
  });
});
