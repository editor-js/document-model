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
});
