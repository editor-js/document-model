/* eslint-disable @typescript-eslint/no-magic-numbers, jsdoc/require-jsdoc -- inline test stubs */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  BlockAddedEvent,
  BlockRemovedEvent,
  BlockToolAdapter,
  createDataKey,
  createInlineToolName,
  EventType,
  PluginType,
  ToolType
} from '@editorjs/sdk';
import type {
  BlockId,
  BlockToolConstructorOptions,
  CoreConfig,
  EditorAPI,
  EditorjsPluginParams,
  ModelEvents
} from '@editorjs/sdk';
import type { EditorJSModel } from '@editorjs/model';
import Core from './index.js';

/**
 * Drives a real `Core` (model, blocks manager, undo manager, document API) with headless tools.
 * Collaboration isn't registered, so core's own undo handles the requests.
 */

const USER = 'user';
const TEXT = createDataKey('text');
const DEBOUNCE = 500;

type BlockInit = Parameters<EditorAPI['blocks']['render']>[0]['blocks'][number];

/**
 * Serialized text input
 * @param value - text of the input
 */
const text = (value: string): object => ({
  $t: 't',
  value,
  fragments: [],
});

/**
 * Block with a single `text` input
 * @param value - text of the input
 * @param id - block id
 */
const paragraph = (value: string, id = 'p1'): BlockInit => ({
  id,
  name: 'paragraph',
  data: { text: text(value) },
} as unknown as BlockInit);

/**
 * Real tool adapter, without rendering
 */
class HeadlessToolAdapter extends BlockToolAdapter {
  protected handleModelUpdate(): void {}
}

class HeadlessAdapter {
  public static type = PluginType.Adapter as const;
  public static name = 'headless-adapter';

  #params: EditorjsPluginParams;

  constructor(params: EditorjsPluginParams) {
    this.#params = params;
  }

  public createBlockToolAdapter(id: BlockId): BlockToolAdapter {
    const { config, api, eventBus } = this.#params;
    const adapter = new HeadlessToolAdapter(config as Required<CoreConfig>, api, eventBus);

    adapter.setBlockId(id);

    return adapter;
  }

  public destroyBlockToolAdapter(): void {}

  public destroy(): void {}
}

/**
 * Registers its `text` input in the constructor, as Paragraph does
 */
class ParagraphTool {
  public static type = ToolType.Block as const;
  public static name = 'paragraph';
  public static options = { canBeSplit: true };

  /**
   * What each tool instance read for its input when it was built
   */
  public static reads: unknown[] = [];

  constructor({ adapter, api }: BlockToolConstructorOptions) {
    const toolAdapter = adapter as HeadlessToolAdapter;

    ParagraphTool.reads.push(api.blocks.getData({
      block: toolAdapter.getBlockId(),
      key: 'text',
    }));
    toolAdapter.registerTextInputKey('text');
  }

  public render(): Promise<object> {
    return Promise.resolve({});
  }
}

/**
 * Has several inputs, all present in the initial data
 */
class ColumnsTool {
  public static type = ToolType.Block as const;
  public static name = 'columns';
  public static options = { canBeSplit: true };

  public render(): Promise<object> {
    return Promise.resolve({});
  }
}

describe('Undo steps in Core', () => {
  let core: Core;
  let api: EditorAPI;
  let model: EditorJSModel;

  /**
   * Integrator's `onModelUpdate` callback, set by a test after the document is loaded
   */
  let onModelUpdate: (() => void) | undefined;

  /**
   * Lets microtasks of the current task run
   */
  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  };

  /**
   * Ends the current browser task: its microtasks, then the task-end timer
   */
  const endTask = async (): Promise<void> => {
    await flushMicrotasks();
    jest.advanceTimersByTime(0);
  };

  /**
   * Types the text, each character in a task of its own
   * @param value - text to type
   * @param start - offset to type at
   */
  const type = async (value: string, start: number): Promise<void> => {
    for (const [i, char] of [...value].entries()) {
      model.insertText(USER, 0, TEXT, char, start + i);
      await endTask();
    }
  };

  /**
   * Texts of the document's blocks
   */
  const texts = (): string[] => model.serialized.blocks.map(({ data }) => (data.text as { value: string }).value);

  /**
   * Replaces the document
   * @param blocks - blocks of the new document
   */
  const load = async (...blocks: BlockInit[]): Promise<void> => {
    api.blocks.render({
      identifier: 'doc',
      blocks,
      properties: {},
    } as Parameters<EditorAPI['blocks']['render']>[0]);
    await endTask();
  };

  /**
   * Sets a callback that `onModelUpdate` runs once, as soon as the condition holds
   * @param condition - state of the model to react to
   * @param callback - what the integrator does
   */
  const once = (condition: () => boolean, callback: () => void): void => {
    onModelUpdate = (): void => {
      if (condition()) {
        onModelUpdate = undefined;
        callback();
      }
    };
  };

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
    ParagraphTool.reads = [];
    onModelUpdate = undefined;

    core = new Core({
      holder: {} as HTMLElement,
      userId: USER,
      data: { blocks: [] },
      onModelUpdate: (updated: unknown) => {
        model = updated as EditorJSModel;
        onModelUpdate?.();
      },
    } as unknown as CoreConfig);

    core.use(HeadlessAdapter as never);
    core.use(ParagraphTool as never);
    core.use(ColumnsTool as never);
    core.use(class Probe {
      public static type = PluginType.Plugin as const;
      public static name = 'probe';

      constructor(params: EditorjsPluginParams) {
        api = params.api;
      }
    } as never);

    await core.initialize();
  });

  afterEach(() => {
    core.destroy();
    jest.useRealTimers();
  });

  describe('Enter', () => {
    it('should undo and redo a split in the middle of a paragraph in one step', async () => {
      await load(paragraph('Hello world'));

      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 5,
      });
      await endTask();

      expect(texts()).toEqual(['Hello', ' world']);

      api.document.undo();
      await flushMicrotasks();

      expect(texts()).toEqual(['Hello world']);

      api.document.redo();
      await flushMicrotasks();

      expect(texts()).toEqual(['Hello', ' world']);

      api.document.undo();

      expect(texts()).toEqual(['Hello world']);
    });

    it('should keep typing before Enter as a separate step', async () => {
      await load(paragraph('Hello'));
      await type('ab', 5);

      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 3,
      });
      await endTask();

      api.document.undo();
      expect(texts()).toEqual(['Helloab']);

      api.document.undo();
      expect(texts()).toEqual(['Hello']);
    });

    it('should undo a split of a block with three inputs in one step, restoring their order', async () => {
      const data = {
        a: text('first'),
        b: text('second'),
        c: text('third'),
      };

      await load({
        id: 'c1',
        name: 'columns',
        data,
      } as unknown as BlockInit);

      const before = JSON.stringify(model.serialized.blocks);

      api.blocks.split({
        block: 0,
        key: 'a',
        offset: 2,
      });
      await endTask();

      expect(model.serialized.blocks).toHaveLength(2);
      expect(Object.keys(model.serialized.blocks[0].data)).toEqual(['a']);

      api.document.undo();
      await endTask();

      expect(JSON.stringify(model.serialized.blocks)).toBe(before);

      /**
       * Re-creating the inputs didn't count as a new change, which would have cleared the redo stack
       */
      api.document.redo();

      expect(model.serialized.blocks).toHaveLength(2);
    });

    it('should not restore formatting of the text before the caret exactly (known limitation)', async () => {
      /**
       * Pins today's behaviour, not the wanted one: TextRemovedEvent carries only a string, and re-inserted text joins
       * the formatted run before it. The follow-up is fragments on TextRemovedEvent (design R7)
       */
      await load(paragraph('Hello world'));
      model.format(USER, 0, TEXT, createInlineToolName('bold'), 0, 5);
      await endTask();

      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 5,
      });
      await endTask();
      api.document.undo();

      expect(texts()).toEqual(['Hello world']);
      expect(model.getFragments(0, TEXT)).toEqual([expect.objectContaining({ range: [0, 11] })]);
    });
  });

  describe('typing around other actions', () => {
    it('should undo a run of keystrokes in one step', async () => {
      await load(paragraph(''));
      await type('abc', 0);

      api.document.undo();

      expect(texts()).toEqual(['']);
    });

    it('should keep recording after a redo, and undo the redone step in the right order', async () => {
      await load(paragraph(''));
      await type('abc', 0);
      api.document.undo();
      api.document.redo();
      model.insertText(USER, 0, TEXT, 'pasted', 3);
      await endTask();

      api.document.undo();
      expect(texts()).toEqual(['abc']);

      api.document.undo();
      expect(texts()).toEqual(['']);
    });

    it('should undo pasted text separately from the typing before and after it', async () => {
      await load(paragraph(''));
      await type('ab', 0);
      model.insertText(USER, 0, TEXT, 'pasted', 2);
      await endTask();
      await type('cd', 8);

      const states = [];

      for (let i = 0; i < 3; i++) {
        api.document.undo();
        states.push(texts()[0]);
      }

      expect(states).toEqual(['abpasted', 'ab', '']);
    });

    it('should start a new step for typing after Enter', async () => {
      await load(paragraph('Hello'));
      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 2,
      });
      await endTask();
      await type('y', 2);

      api.document.undo();

      expect(texts()).toEqual(['He', 'llo']);
    });

    it('should merge typing that continues a replaced selection into its step', async () => {
      await load(paragraph('old'));
      model.removeText(USER, 0, TEXT, 0, 3);
      model.insertText(USER, 0, TEXT, 'n', 0);
      await endTask();
      await type('ew', 1);

      expect(texts()).toEqual(['new']);

      api.document.undo();

      expect(texts()).toEqual(['old']);
    });

    it('should undo consecutive actions one by one', async () => {
      await load(paragraph('abc'));

      for (const offset of [2, 1]) {
        api.blocks.split({
          block: 0,
          key: 'text',
          offset,
        });
        await endTask();
      }

      expect(texts()).toEqual(['a', 'b', 'c']);

      api.document.undo();
      expect(texts()).toEqual(['ab', 'c']);

      api.document.undo();
      expect(texts()).toEqual(['abc']);
    });

    it('should undo a keystroke and Enter together when both ran before the task-end timer', async () => {
      await load(paragraph('ab'));
      model.insertText(USER, 0, TEXT, 'c', 2);
      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 1,
      });
      await endTask();

      api.document.undo();

      expect(texts()).toEqual(['ab']);
    });

    it('should record buffered changes before undo when the task has not ended', async () => {
      await load(paragraph(''));
      await type('a', 0);
      model.insertText(USER, 0, TEXT, 'b', 1);

      api.document.undo();

      expect(texts()).toEqual(['']);
    });
  });

  describe('formatting', () => {
    it('should undo and redo applying and removing an inline format', async () => {
      const bold = createInlineToolName('bold');
      const fragments = (): unknown[] => model.getFragments(0, TEXT);

      await load(paragraph('Hello'));
      model.format(USER, 0, TEXT, bold, 0, 5);
      await endTask();
      model.unformat(USER, 0, TEXT, bold, 0, 5);
      await endTask();

      api.document.undo();
      expect(fragments()).toHaveLength(1);

      api.document.undo();
      expect(fragments()).toHaveLength(0);

      api.document.redo();
      expect(fragments()).toHaveLength(1);

      api.document.redo();
      expect(fragments()).toHaveLength(0);
    });
  });

  describe('changes made by onModelUpdate', () => {
    it('should undo a synchronous change in the same step, at the offsets where both were applied', async () => {
      await load(paragraph('world'));
      once(() => texts()[0] === 'world!', () => model.insertText(USER, 0, TEXT, 'Hello ', 0));

      model.insertText(USER, 0, TEXT, '!', 5);
      await endTask();

      expect(texts()).toEqual(['Hello world!']);

      api.document.undo();

      expect(texts()).toEqual(['world']);

      api.document.redo();

      expect(texts()).toEqual(['Hello world!']);
    });

    it('should undo a change made in a microtask in the same step', async () => {
      await load(paragraph('a'));
      once(() => texts()[0] === 'ab', () => {
        queueMicrotask(() => model.insertText(USER, 0, TEXT, 'later', 0));
      });

      model.insertText(USER, 0, TEXT, 'b', 1);
      await endTask();

      expect(texts()).toEqual(['laterab']);

      api.document.undo();

      expect(texts()).toEqual(['a']);
    });

    it('should record a change made in a later task as a separate step', async () => {
      await load(paragraph('a'));
      once(() => texts()[0] === 'ab', () => {
        setTimeout(() => model.insertText(USER, 0, TEXT, 'later', 0), 10);
      });

      model.insertText(USER, 0, TEXT, 'b', 1);
      await endTask();
      jest.advanceTimersByTime(10);
      await endTask();

      expect(texts()).toEqual(['laterab']);

      api.document.undo();
      expect(texts()).toEqual(['ab']);

      api.document.undo();
      expect(texts()).toEqual(['a']);
    });
  });

  describe('undo requested from onModelUpdate', () => {
    it('should undo the whole Enter once, after the action has finished', async () => {
      const events: ModelEvents[] = [];

      await load(paragraph('Hello world'));
      once(() => texts()[0] === 'Hello', () => api.document.undo());
      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        events.push(event);
      });

      api.blocks.split({
        block: 0,
        key: 'text',
        offset: 5,
      });

      /**
       * The undo waits for the split to finish
       */
      expect(texts()).toEqual(['Hello', ' world']);

      await endTask();

      expect(texts()).toEqual(['Hello world']);
      expect(events.map(({ detail }) => (detail.index as { blockIndex?: number }).blockIndex)).not.toContain(-1);

      /**
       * Nothing was recorded by the split or the replay beyond the one step, which redo re-applies
       */
      api.document.undo();
      expect(texts()).toEqual(['Hello world']);

      api.document.redo();
      expect(texts()).toEqual(['Hello', ' world']);
    });

    it('should run two requests in order, each undoing one step', async () => {
      await load(paragraph(''));
      await type('a', 0);
      jest.advanceTimersByTime(DEBOUNCE);
      await type('b', 1);
      jest.advanceTimersByTime(DEBOUNCE);
      once(() => texts()[0] === 'abc', () => {
        api.document.undo();
        api.document.undo();
      });

      model.insertText(USER, 0, TEXT, 'c', 2);
      await endTask();

      expect(texts()).toEqual(['a']);
    });

    it('should apply an undo made outside a dispatch before it returns', async () => {
      await load(paragraph(''));
      await type('a', 0);

      api.document.undo();

      expect(texts()).toEqual(['']);
    });

    it.each(['render', 'clear'] as const)('should drop the request when %s() replaces the document first', async (method) => {
      await load(paragraph('old'));
      once(() => texts()[0] === 'old!', () => api.document.undo());

      model.insertText(USER, 0, TEXT, '!', 3);

      if (method === 'render') {
        api.blocks.render({
          identifier: 'doc',
          blocks: [],
          properties: {},
        } as Parameters<EditorAPI['blocks']['render']>[0]);
      } else {
        api.blocks.clear();
      }

      model.addBlock(USER, paragraph('new', 'n1'), 0);
      await endTask();

      expect(texts()).toEqual(['new']);

      api.document.undo();

      expect(texts()).toEqual([]);
    });

    it('should drop the request when core is destroyed first', async () => {
      await load(paragraph('a'));
      once(() => texts()[0] === 'ab', () => api.document.undo());

      model.insertText(USER, 0, TEXT, 'b', 1);
      core.destroy();
      await endTask();

      expect(texts()).toEqual(['ab']);
    });
  });

  describe('changes made in reaction to an undo (known limitation)', () => {
    /**
     * These pin today's behaviour, not the wanted one (design R6). Recording such changes into the replayed step is a
     * separate change
     */
    it('should not record a synchronous change made while an undo is replayed', async () => {
      await load(paragraph(''));
      await type('a', 0);
      once(() => texts()[0] === '', () => model.insertText(USER, 0, TEXT, 'listener', 0));

      api.document.undo();
      expect(texts()).toEqual(['listener']);

      api.document.undo();
      expect(texts()).toEqual(['listener']);
    });

    it('should clear the redo stack when a listener changes the model in a later task after an undo', async () => {
      await load(paragraph(''));
      await type('a', 0);
      once(() => texts()[0] === '', () => {
        setTimeout(() => model.insertText(USER, 0, TEXT, 'listener', 0), 10);
      });

      api.document.undo();
      jest.advanceTimersByTime(10);
      await endTask();
      api.document.redo();

      expect(texts()).toEqual(['listener']);
    });
  });

  describe('replacing the document', () => {
    it('should do nothing on undo and redo after render()', async () => {
      await load(paragraph(''));
      await type('a', 0);
      jest.advanceTimersByTime(DEBOUNCE);
      await type('b', 1);
      api.document.undo();

      await load(paragraph('new'));
      api.document.undo();
      api.document.redo();

      expect(texts()).toEqual(['new']);
    });

    it('should do nothing on undo after clear()', async () => {
      await load(paragraph(''));
      await type('a', 0);

      api.blocks.clear();
      api.document.undo();

      expect(texts()).toEqual([]);
    });
  });

  describe('replacing the document with invalid data', () => {
    it('should do nothing on undo after render() throws', async () => {
      await load(paragraph('old'));
      api.blocks.delete({ block: 0 });
      await endTask();

      expect(() => api.blocks.render({ blocks: [paragraph('a', 'same'), paragraph('b', 'same')] } as never)).toThrow('already exists');

      api.document.undo();

      expect(texts()).toEqual(['a']);
    });
  });

  describe('replacing the document from a model listener', () => {
    /**
     * Makes a change whose listener replaces the document
     * @param replace - replaces the document
     */
    async function replaceDuringChange(replace: () => void): Promise<void> {
      await load(paragraph('old'));

      onModelUpdate = () => {
        onModelUpdate = undefined;
        replace();
      };
      model.insertText(USER, 0, TEXT, 'x', 3);
    }

    it.each([
      ['render()', () => api.blocks.render({ blocks: [paragraph('new', 'n1')] } as never), ['new']],
      ['clear()', () => api.blocks.clear(), []],
    ])('should do nothing on undo after %s, once the task has ended', async (_name, replace, expected) => {
      await replaceDuringChange(replace);
      await endTask();

      api.document.undo();

      expect(texts()).toEqual(expected);
    });

    it('should do nothing on undo in the same task', async () => {
      await replaceDuringChange(() => api.blocks.render({ blocks: [paragraph('new', 'n1')] } as never));

      api.document.undo();

      expect(texts()).toEqual(['new']);
    });

    it('should record changes made to the new document in a later task', async () => {
      await replaceDuringChange(() => api.blocks.render({ blocks: [paragraph('new', 'n1')] } as never));
      await endTask();
      await type('!', 3);

      expect(texts()).toEqual(['new!']);

      api.document.undo();

      expect(texts()).toEqual(['new']);
    });
  });

  describe('a block added and removed in one dispatch', () => {
    it('should build its tool without throwing or creating inputs, and deliver the events in order', async () => {
      const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const events: [string, string | undefined, number][] = [];
      const empty = (id: string): BlockInit => ({
        id,
        name: 'paragraph',
        data: {},
      } as unknown as BlockInit);

      await load(paragraph('a'));
      ParagraphTool.reads = [];
      once(() => texts()[0] === 'ab', () => {
        model.addBlock(USER, empty('x'), 1);
        model.addBlock(USER, empty('y'), 2);
        model.removeBlock(USER, 1);
      });
      model.addEventListener(EventType.Changed, (event: ModelEvents) => {
        if (event instanceof BlockAddedEvent || event instanceof BlockRemovedEvent) {
          events.push([event.detail.action, event.detail.data.id, event.detail.index.blockIndex]);
        }
      });

      model.insertText(USER, 0, TEXT, 'b', 1);
      await endTask();

      expect(events).toEqual([['added', 'x', 1], ['added', 'y', 2], ['removed', 'x', 1]]);
      expect(ParagraphTool.reads).toEqual([undefined, undefined]);
      expect(model.serialized.blocks.map(({ id }) => id)).toEqual(['p1', 'y']);
      expect(texts()).toEqual(['ab', '']);
      expect(error).not.toHaveBeenCalled();

      error.mockRestore();
    });
  });
});
