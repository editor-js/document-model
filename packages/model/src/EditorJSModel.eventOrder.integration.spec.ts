/* eslint-disable @typescript-eslint/no-magic-numbers */
import { runInThisContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BlockAddedEvent,
  BlockRemovedEvent,
  CaretManagerCaretUpdatedEvent,
  createBlockId,
  createDataKey,
  DataNodeAddedEvent,
  EventType,
  Index,
  TextAddedEvent,
  type CaretManagerEvents,
  type ModelEvents
} from '@editorjs/model-types';
import { EditorJSModel } from './EditorJSModel.js';

/**
 * Errors thrown while an event is dispatched aren't thrown to the caller: Node reports them as uncaught on the next
 * tick. Jest's own handlers, which would fail the run, are replaced until then.
 * Jest gives tests a copy of `process`, so the real one is taken from the outer context
 * @param callback - code whose listeners throw
 * @returns the reported errors
 */
async function collectUncaughtErrors(callback: () => void): Promise<unknown[]> {
  const realProcess = runInThisContext('process') as NodeJS.Process;
  const handlers = realProcess.listeners('uncaughtException');
  const errors: unknown[] = [];

  realProcess.removeAllListeners('uncaughtException');
  realProcess.on('uncaughtException', error => errors.push(error));

  try {
    callback();

    await new Promise(resolve => setTimeout(resolve, 0));
  } finally {
    realProcess.removeAllListeners('uncaughtException');
    handlers.forEach(handler => realProcess.on('uncaughtException', handler));
  }

  return errors;
}

const USER = 'user';
const REMOTE_USER = 'remote-user';
const TEXT = createDataKey('text');

/**
 * Creates block data with a text input
 * @param value - text of the input
 * @param id - block id
 */
const paragraph = (value: string, id?: string): {
  id?: string;
  name: string;
  data: Record<string, unknown>;
} => ({
  ...(id !== undefined && { id }),
  name: 'paragraph',
  data: {
    text: {
      $t: 't',
      value,
      fragments: [],
    },
  },
});

describe('[Integration tests] EditorJSModel event order', () => {
  let model: EditorJSModel;

  /**
   * Text inserts received by a listener, as inserted strings
   * @param target - array to collect the strings in
   */
  const collectText = (target: string[]) => (event: ModelEvents): void => {
    if (event instanceof TextAddedEvent) {
      target.push(event.detail.data);
    }
  };

  /**
   * Runs the callback on the first `Changed` event only
   * @param callback - change to make from the listener
   */
  const onFirstChange = (callback: (event: ModelEvents) => void): void => {
    model.addEventListener(EventType.Changed, callback, { once: true });
  };

  beforeEach(async () => {
    model = new EditorJSModel(USER, { identifier: 'doc' });
    model.initializeDocument({ blocks: [paragraph('', 'first')] });

    /**
     * Let the construction microtasks of the initial block pass
     */
    await Promise.resolve();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('changes made by listeners', () => {
    it('should deliver a listener\'s change to every listener after the change that caused it', () => {
      const a: string[] = [];
      const b: string[] = [];

      model.addEventListener(EventType.Changed, collectText(a));
      onFirstChange(() => model.insertText(USER, 0, TEXT, 'Y', 1));
      model.addEventListener(EventType.Changed, collectText(b));

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(a).toEqual(['X', 'Y']);
      expect(b).toEqual(['X', 'Y']);
    });

    it('should deliver the queued event only after the listener that made the change has returned', () => {
      const log: string[] = [];

      onFirstChange(() => {
        model.insertText(USER, 0, TEXT, 'Y', 1);
        log.push('listener returned');
      });
      model.addEventListener(EventType.Changed, collectText(log));

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(log).toEqual(['listener returned', 'X', 'Y']);
    });

    it('should apply the listener\'s change at once', () => {
      let textInListener = '';

      onFirstChange(() => {
        model.insertText(USER, 0, TEXT, 'Y', 1);
        textInListener = model.getText(0, TEXT);
      });

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(textInListener).toBe('XY');
    });

    it('should keep the index and userId of the change a queued event describes', () => {
      const received: [string, number | undefined, string | number][] = [];

      onFirstChange(() => {
        model.insertText(REMOTE_USER, 0, TEXT, 'Y', 1);
        /**
         * Moves the block, so an index computed on delivery would be wrong
         */
        model.addBlock(USER, {
          name: 'paragraph',
          data: {},
        }, 0);
      });
      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof TextAddedEvent) {
          received.push([event.detail.data, event.detail.index.blockIndex, event.detail.userId]);
        }
      });

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(received).toEqual([['X', 0, USER], ['Y', 0, REMOTE_USER]]);
    });

    it('should dispatch changes nested several levels deep before the outermost change returns', () => {
      const received: string[] = [];
      const next: Record<string, string> = {
        a: 'b',
        b: 'c',
        c: 'd',
      };

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof TextAddedEvent && next[event.detail.data] !== undefined) {
          model.insertText(USER, 0, TEXT, next[event.detail.data]);
        }
      });
      model.addEventListener(EventType.Changed, collectText(received));

      model.insertText(USER, 0, TEXT, 'a', 0);

      expect(received).toEqual(['a', 'b', 'c', 'd']);
    });

    it('should dispatch queued events when dispatching one of them throws', async () => {
      const received: string[] = [];
      const { dispatchEvent } = model;

      onFirstChange(() => model.insertText(USER, 0, TEXT, 'Y', 1));
      model.addEventListener(EventType.Changed, collectText(received));

      jest.spyOn(model, 'dispatchEvent').mockImplementationOnce((event) => {
        dispatchEvent.call(model, event);

        throw new Error('dispatch failed');
      });

      const errors = await collectUncaughtErrors(() => model.insertText(USER, 0, TEXT, 'X', 0));

      expect(received).toEqual(['X', 'Y']);
      expect(model.isDispatching).toBe(false);
      expect(errors).toEqual([expect.objectContaining({ message: 'dispatch failed' })]);
    });

    it('should dispatch queued events when a listener throws after its change', async () => {
      const received: string[] = [];

      onFirstChange(() => {
        model.insertText(USER, 0, TEXT, 'Y', 1);

        throw new Error('listener failed');
      });
      model.addEventListener(EventType.Changed, collectText(received));

      const errors = await collectUncaughtErrors(() => model.insertText(USER, 0, TEXT, 'X', 0));

      expect(received).toEqual(['X', 'Y']);
      expect(errors).toEqual([expect.objectContaining({ message: 'listener failed' })]);
    });
  });

  describe('caret events', () => {
    /**
     * Records text and caret events in the order they arrive
     */
    const recordOrder = (): string[] => {
      const log: string[] = [];

      model.addEventListener(EventType.Changed, collectText(log));
      model.addEventListener(EventType.CaretManagerUpdated, (event: CaretManagerEvents) => {
        if (event instanceof CaretManagerCaretUpdatedEvent) {
          log.push('caret');
        }
      });

      return log;
    };

    it('should stay behind the changes a listener made before moving the caret', () => {
      const caret = model.createCaret(USER);

      onFirstChange(() => {
        model.insertText(USER, 0, TEXT, 'Y', 1);
        caret.update(Index.text([{
          blockIndex: 0,
          dataKey: TEXT,
          textRange: [2, 2],
        }]));
      });
      const log = recordOrder();

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(log).toEqual(['X', 'Y', 'caret']);
    });

    it('should follow the remote change that moved the caret, with the caret already updated', () => {
      model.insertText(USER, 0, TEXT, 'abc', 0);
      model.createCaret(USER, Index.text([{
        blockIndex: 0,
        dataKey: TEXT,
        textRange: [3, 3],
      }]));

      let caretInListener: unknown;

      onFirstChange(() => {
        caretInListener = (model.getCaret(USER)?.index as { textRange?: unknown }).textRange;
      });
      const log = recordOrder();

      model.insertText(REMOTE_USER, 0, TEXT, 'R', 0);

      expect(log).toEqual(['R', 'caret']);
      expect(caretInListener).toEqual([4, 4]);
    });
  });

  describe('.isDispatching', () => {
    it('should be true while events are dispatched, queued ones included, and false otherwise', () => {
      const states: boolean[] = [];

      onFirstChange(() => model.insertText(USER, 0, TEXT, 'Y', 1));
      model.addEventListener(EventType.Changed, () => states.push(model.isDispatching));

      expect(model.isDispatching).toBe(false);

      model.insertText(USER, 0, TEXT, 'X', 0);

      expect(states).toEqual([true, true]);
      expect(model.isDispatching).toBe(false);
    });

    it('should be true while a caret event is dispatched', () => {
      let state = false;

      model.addEventListener(EventType.CaretManagerUpdated, () => {
        state = model.isDispatching;
      });
      model.createCaret(USER);

      expect(state).toBe(true);
      expect(model.isDispatching).toBe(false);
    });
  });

  describe('blocks removed in the task that added them', () => {
    it('should not dispatch events of a block removed before its construction microtask', async () => {
      const received: ModelEvents[] = [];

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        received.push(event);
      });

      model.addBlock(USER, paragraph('text', 'gone'), 1);
      model.removeBlock(USER, 1);
      await Promise.resolve();

      expect(received.map(event => event.constructor)).toEqual([BlockAddedEvent, BlockRemovedEvent]);
    });

    it('should still dispatch construction events of a block that stays', async () => {
      const received: ModelEvents[] = [];

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        received.push(event);
      });

      model.addBlock(USER, paragraph('text'), 1);
      await Promise.resolve();

      expect(received.map(event => event.constructor)).toEqual([BlockAddedEvent, DataNodeAddedEvent]);
    });

    /**
     * Stands in for a block tool: reads its input when its block is added, and creates it if it's missing
     * @param id - block the tool belongs to
     */
    const registerTool = (id: string): { reads: unknown[] } => {
      const reads: unknown[] = [];
      const blockId = createBlockId(id);

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (!(event instanceof BlockAddedEvent) || event.detail.data.id !== id) {
          return;
        }

        const data = model.getDataNode(blockId, TEXT);

        reads.push(data);

        if (data === undefined) {
          model.createDataNode(USER, blockId, TEXT, {
            $t: 't',
            value: 'created',
            fragments: [],
          } as never);
        }
      });

      return { reads };
    };

    it('should read nothing and create nothing for a block that is gone when its event is dispatched', async () => {
      const events: [string, number][] = [];

      model.clearBlocks();

      model.addEventListener(EventType.Changed, () => {
        model.addBlock(USER, {
          id: 'x',
          name: 'paragraph',
          data: {},
        }, 0);
        model.addBlock(USER, {
          id: 'y',
          name: 'paragraph',
          data: {},
        }, 1);
        model.removeBlock(USER, 0);
      }, { once: true });

      const { reads } = registerTool('x');

      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof BlockAddedEvent || event instanceof BlockRemovedEvent) {
          events.push([`${event.detail.action} ${event.detail.data.id}`, event.detail.index.blockIndex]);
        }
      });

      model.setProperty(USER, 'readOnly', true);
      await Promise.resolve();

      expect(reads).toEqual([undefined]);
      expect(events).toEqual([['added x', 0], ['added y', 1], ['removed x', 0]]);
      expect(model.serialized.blocks).toEqual([expect.objectContaining({
        id: 'y',
        data: {},
      })]);
    });

    it('should not touch another block added with the same id', async () => {
      onFirstChange(() => {
        model.addBlock(USER, {
          id: 'x',
          name: 'paragraph',
          data: {},
        }, 1);
        model.removeBlock(USER, 1);
        model.addBlock(USER, paragraph('second', 'x'), 1);
      });

      const { reads } = registerTool('x');

      model.insertText(USER, 0, TEXT, 'X', 0);
      await Promise.resolve();

      expect(reads).toEqual([undefined, expect.objectContaining({ value: 'second' })]);
      expect(model.getText(1, TEXT)).toBe('second');
    });

    it('should let a tool create inputs of a block that is still there', async () => {
      onFirstChange(() => model.addBlock(USER, {
        id: 'x',
        name: 'paragraph',
        data: {},
      }, 1));
      registerTool('x');

      model.insertText(USER, 0, TEXT, 'X', 0);
      await Promise.resolve();

      expect(model.getText(1, TEXT)).toBe('created');
    });

    it('should throw for a missing block once its event has been dispatched', () => {
      model.addBlock(USER, paragraph('', 'x'), 1);
      model.removeBlock(USER, 1);

      expect(() => model.getDataNode(createBlockId('x'), TEXT)).toThrow('Block with id "x" not found');
    });
  });
});
