/* @jest-environment @stryker-mutator/jest-runner/jest-env/jsdom */
/* eslint-disable @typescript-eslint/no-magic-numbers */
import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { BlockId, CoreConfig, DropTarget, EditorAPI, EventBus, MergeResult } from '@editorjs/sdk';
import { BeforeInputUIEventName, createDataKey, Index, TextAddedEvent, TextIndex } from '@editorjs/sdk';

/**
 * The DOM helpers package ships extensionless ESM imports that Jest can't resolve
 */
jest.unstable_mockModule('@editorjs/dom', () => ({
  isNativeInput: jest.fn(() => false),
}));

const { DOMBlockToolAdapter } = await import('./index.js');
const { CaretAdapter } = await import('../CaretAdapter/index.js');
const { FormattingAdapter } = await import('../FormattingAdapter/index.js');
const { InputsRegistry } = await import('../InputsRegistry/index.js');

/**
 * Event bus that calls listeners synchronously and lets their errors reach the test,
 * where an EventTarget would only report them
 */
class ThrowingEventBus {
  /**
   * Listeners by event type
   */
  #listeners = new Map<string, Set<EventListener>>();

  /**
   * Adds a listener, removed when the passed signal aborts
   * @param type - event type
   * @param listener - listener to call
   * @param options - listener options; only `signal` is supported
   */
  public addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions): void {
    const listeners = this.#listeners.get(type) ?? new Set<EventListener>();

    listeners.add(listener);
    this.#listeners.set(type, listeners);
    options?.signal?.addEventListener('abort', () => listeners.delete(listener));
  }

  /**
   * Removes a listener
   * @param type - event type
   * @param listener - listener to remove
   */
  public removeEventListener(type: string, listener: EventListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  /**
   * Calls every listener of the event's type in order, throwing the first error
   * @param event - event to dispatch
   */
  public dispatchEvent(event: Event): boolean {
    for (const listener of this.#listeners.get(event.type) ?? []) {
      listener(event);
    }

    return true;
  }
}

/**
 * Block of the fake document
 */
interface FakeBlock {
  /** Block id */
  id: string;
  /** Text of each text input, in model order */
  inputs: Record<string, string>;
  /** Order the inputs are attached in, if not the model order */
  attachOrder?: string[];
  /** False for a block whose render() has not finished: its inputs are not attached */
  rendered?: boolean;
}

/**
 * Serialized caret segment, as asserted in the tests
 */
interface CaretPosition {
  /** Block index */
  blockIndex: number;
  /** Data key */
  dataKey: string;
  /** Text range */
  textRange: [number, number];
}

/**
 * Test harness: fake document, stub API, real adapters
 */
interface Harness {
  /** Stub API */
  api: {
    blocks: Record<string, jest.Mock>;
    text: Record<string, jest.Mock>;
  };
  /** Caret adapter shared by the block adapters */
  caretAdapter: InstanceType<typeof CaretAdapter>;
  /** Input elements by block id and key */
  inputs: Record<string, Record<string, HTMLElement>>;
  /** Dispatches a delegated beforeinput event */
  fire: (inputType: string, range: AbstractRange, data?: string, drop?: DropTarget) => void;
  /** Last caret position set by the adapters, or undefined */
  lastCaret: () => CaretPosition | CaretPosition[] | undefined;
  /** Removes the holder and destroys the adapters */
  destroy: () => void;
}

/**
 * Creates the fake document, the adapters and their DOM
 * @param blocks - blocks of the document
 * @param mergeResult - what the stub merge returns, with the block ids it removes from the fake document
 */
function setup(blocks: FakeBlock[], mergeResult?: MergeResult & { removes?: string[] }): Harness {
  const find = (block: number | string): FakeBlock => {
    const found = typeof block === 'number' ? blocks[block] : blocks.find(candidate => candidate.id === block);

    if (found === undefined) {
      throw new Error(`Block ${block} does not exist`);
    }

    return found;
  };

  const caretUpdate = jest.fn();
  const api = {
    selection: {
      createCaret: jest.fn(() => ({
        index: null,
        userId: 'user',
        update: caretUpdate,
      })),
      onCaretUpdate: jest.fn(() => jest.fn()),
      getCaret: jest.fn(() => undefined),
    },
    document: {
      onUpdate: jest.fn(() => jest.fn()),
    },
    blocks: {
      getIndexById: jest.fn((id: string) => blocks.findIndex(block => block.id === id)),
      getIdByIndex: jest.fn((index: number) => blocks[index]?.id),
      getBlocksCount: jest.fn(() => blocks.length),
      getTextKeys: jest.fn(({ block }: { block: number | string }) => Object.keys(find(block).inputs)),
      merge: jest.fn(() => {
        if (mergeResult === undefined) {
          throw new Error('Unexpected merge');
        }

        const { removes = [], ...junction } = mergeResult;

        removes.forEach(id => blocks.splice(blocks.findIndex(block => block.id === id), 1));

        return junction;
      }),
      delete: jest.fn(({ block }: { block: string }) => {
        blocks.splice(blocks.findIndex(candidate => candidate.id === block), 1);
      }),
      removeRange: jest.fn(),
      split: jest.fn(),
    },
    text: {
      get: jest.fn(({ block, key }: {
        block: string;
        key: string;
      }) => find(block).inputs[key]),
      getFragments: jest.fn(() => []),
      insert: jest.fn(),
      remove: jest.fn(() => ''),
    },
  };

  const config = {
    holder: document.createElement('div'),
    userId: 'user',
  } as unknown as Required<CoreConfig>;
  const eventBus = new ThrowingEventBus() as unknown as EventBus;
  const registry = new InputsRegistry();
  const editorApi = api as unknown as EditorAPI;
  const caretAdapter = new CaretAdapter(config, editorApi, registry);
  const formattingAdapter = new FormattingAdapter(editorApi, caretAdapter, eventBus);
  const adapters: InstanceType<typeof DOMBlockToolAdapter>[] = [];
  const inputs: Record<string, Record<string, HTMLElement>> = {};

  document.body.append(config.holder);

  blocks.forEach((block) => {
    const element = document.createElement('div');
    const adapter = new DOMBlockToolAdapter(config, eventBus, caretAdapter, formattingAdapter, registry, editorApi);

    registry.insertBlock(block.id as BlockId);
    adapter.setBlockId(block.id as BlockId);
    adapters.push(adapter);
    inputs[block.id] = {};
    config.holder.append(element);

    if (block.rendered === false) {
      return;
    }

    (block.attachOrder ?? Object.keys(block.inputs)).forEach((key) => {
      const input = document.createElement('div');

      element.append(input);
      adapter.setInput(key, input);
      inputs[block.id][key] = input;
    });
  });

  return {
    api: api as unknown as Harness['api'],
    caretAdapter,
    inputs,
    fire: (inputType, targetRange, data, drop) => {
      eventBus.dispatchEvent(Object.assign(new Event(`ui:${BeforeInputUIEventName}`), {
        detail: {
          data,
          inputType,
          isComposing: false,
          targetRanges: [targetRange],
          isCrossInputSelection: true,
          drop,
        },
      }));
    },
    lastCaret: () => {
      const index = caretUpdate.mock.calls.at(-1)?.[0];

      if (!(index instanceof TextIndex)) {
        return undefined;
      }

      const segments = index.segments.map(({ blockIndex, dataKey, textRange }) => ({
        blockIndex,
        dataKey: dataKey as string,
        textRange,
      }));

      return segments.length === 1 ? segments[0] : segments;
    },
    destroy: () => {
      adapters.forEach(adapter => adapter.destroy());
      caretAdapter.destroy();
      config.holder.remove();
    },
  };
}

/**
 * DOM boundary point at a text offset of an input
 * @param input - input element
 * @param offset - text offset
 */
function point(input: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let node = walker.nextNode();

  while (node !== null) {
    const length = node.textContent?.length ?? 0;

    if (remaining <= length) {
      return [node, remaining];
    }

    remaining -= length;
    node = walker.nextNode();
  }

  return [input, 0];
}

/**
 * Creates a DOM range between two input offsets
 * @param start - start input and offset
 * @param end - end input and offset; the start when omitted
 */
function range(start: [HTMLElement, number], end: [HTMLElement, number] = start): Range {
  const result = document.createRange();

  result.setStart(...point(...start));
  result.setEnd(...point(...end));

  return result;
}

/**
 * Sets the DOM selection to a range
 * @param selected - range to select
 */
function select(selected: Range): void {
  const selection = document.getSelection()!;

  selection.removeAllRanges();
  selection.addRange(selected);
}

const BACKWARD = ['deleteContentBackward', 'deleteWordBackward', 'deleteSoftLineBackward', 'deleteHardLineBackward'];
const FORWARD = ['deleteContentForward', 'deleteWordForward', 'deleteSoftLineForward', 'deleteHardLineForward'];

describe('DOMBlockToolAdapter', () => {
  let harness: Harness;

  beforeEach(() => {
    document.getSelection()?.removeAllRanges();
  });

  afterEach(() => {
    harness.destroy();
  });

  describe('CaretAdapter.getIndexForRange', () => {
    it('should return one segment for a range inside one formatted input, without moving the caret', () => {
      harness = setup([{
        id: 'p',
        inputs: { text: 'Hello world' },
      }]);

      const input = harness.inputs.p.text;

      input.innerHTML = 'Hello <b>wor</b>ld';

      const index = harness.caretAdapter.getIndexForRange(range([input, 2], [input, 8])) as TextIndex;

      expect(index.segments).toEqual([{
        blockIndex: 0,
        dataKey: 'text',
        textRange: [2, 8],
      }]);
      expect(index.isComposite).toBe(false);
      expect(harness.lastCaret()).toBeUndefined();
    });

    it('should skip inputs of a block that is no longer in the document', () => {
      const blocks = [{
        id: 'a',
        inputs: { text: 'Hello' },
      }];

      harness = setup(blocks);

      const input = harness.inputs.a.text;

      blocks.pop();

      expect(harness.caretAdapter.getIndexForRange(range([input, 1], [input, 3]))).toBeNull();
    });

    it('should return ordered segments for a range across blocks, accepting a StaticRange', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      const [startContainer, startOffset] = point(harness.inputs.a.text, 1);
      const [endContainer, endOffset] = point(harness.inputs.b.text, 2);
      const index = harness.caretAdapter.getIndexForRange(new StaticRange({
        startContainer,
        startOffset,
        endContainer,
        endOffset,
      })) as TextIndex;

      expect(index.segments).toEqual([
        {
          blockIndex: 0,
          dataKey: 'text',
          textRange: [1, 5],
        },
        {
          blockIndex: 1,
          dataKey: 'text',
          textRange: [0, 2],
        },
      ]);
    });

    it('should return null for a range outside registered inputs', () => {
      harness = setup([{
        id: 'a',
        inputs: { text: 'Hello' },
      }]);

      const outside = document.createElement('p');

      document.body.append(outside);

      const target = document.createRange();

      target.selectNodeContents(outside);

      expect(harness.caretAdapter.getIndexForRange(target)).toBeNull();
      outside.remove();
    });
  });

  describe('CaretAdapter.dropNextInputStart', () => {
    it.each([
      ['should drop a segment touching the next input of the same block', 0, ['title']],
      ['should keep it when the range starts in the middle of an input', 2, ['title', 'body']],
      ['should keep it when only the boundary is covered', 5, ['title', 'body']],
    ])('%s', (_, start, keys) => {
      harness = setup([{
        id: 'a',
        inputs: {
          title: 'Title',
          body: 'Body',
        },
      }]);

      const { title, body } = harness.inputs.a;
      const index = harness.caretAdapter.getIndexForRange(range([title, start], [body, 0])) as TextIndex;

      expect(index.segments).toHaveLength(2);
      expect(harness.caretAdapter.dropNextInputStart(index).segments.map(({ dataKey }) => dataKey)).toEqual(keys);
    });

    it('should return a range within one input as it is', () => {
      harness = setup([{
        id: 'a',
        inputs: { text: 'Hello' },
      }]);

      const index = harness.caretAdapter.getIndexForRange(range([harness.inputs.a.text, 0])) as TextIndex;

      expect(harness.caretAdapter.dropNextInputStart(index)).toBe(index);
    });
  });

  describe('a range inside one formatted input', () => {
    it('should remove the text once, without merging', () => {
      harness = setup([{
        id: 'p',
        inputs: { text: 'Hello world' },
      }]);

      const input = harness.inputs.p.text;

      input.innerHTML = 'Hello <b>wor</b>ld';
      harness.fire('deleteContent', range([input, 2], [input, 8]));

      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'p',
        key: 'text',
        start: 2,
        end: 8,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });
  });

  describe('classifying a target range', () => {
    it('should remove text from each input of a range across two inputs of one block, keeping the block', () => {
      harness = setup([{
        id: 'p',
        inputs: {
          title: 'Title',
          text: 'Body',
        },
      }]);

      const { title, text } = harness.inputs.p;

      harness.fire('deleteContent', range([title, 2], [text, 2]));

      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'p',
        key: 'title',
        start: 2,
        end: 5,
      });
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'p',
        key: 'text',
        start: 0,
        end: 2,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.blocks.delete).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'title',
        textRange: [2, 2],
      });
    });

    it('should remove text from each of three inputs of one block', () => {
      harness = setup([{
        id: 'p',
        inputs: {
          a: 'One',
          b: 'Two',
          c: 'Three',
        },
      }]);

      const { a, c } = harness.inputs.p;

      harness.fire('deleteContentBackward', range([a, 1], [c, 2]));

      expect(harness.api.text.remove.mock.calls).toEqual([
        [{
          block: 'p',
          key: 'a',
          start: 1,
          end: 3,
        }],
        [{
          block: 'p',
          key: 'b',
          start: 0,
          end: 3,
        }],
        [{
          block: 'p',
          key: 'c',
          start: 0,
          end: 2,
        }],
      ]);
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.blocks.delete).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'a',
        textRange: [1, 1],
      });
    });

    it('should split the block where the range started on Enter over a range across its inputs', () => {
      harness = setup([{
        id: 'p',
        inputs: {
          title: 'Title',
          text: 'Body',
        },
      }]);

      const { title, text } = harness.inputs.p;

      harness.fire('insertParagraph', range([title, 2], [text, 2]));

      expect(harness.api.text.remove).toHaveBeenCalledTimes(2);
      expect(harness.api.blocks.split).toHaveBeenCalledWith({
        block: 'p',
        key: 'title',
        offset: 2,
      });
    });

    it('should treat a range whose segments belong to two blocks as crossing blocks', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 3,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 3], [harness.inputs.b.text, 2]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);

      const { index } = harness.api.blocks.merge.mock.calls[0][0] as { index: TextIndex };

      expect(index.segments.map(({ blockIndex, dataKey, textRange }) => [blockIndex, dataKey, textRange])).toEqual([
        [0, 'text', [3, 5]],
        [1, 'text', [0, 2]],
      ]);
    });
  });

  describe('range ending at offset 0 of the next block', () => {
    it('should drop the last segment when the range starts at offset 0, leaving one block', () => {
      harness = setup([
        {
          id: 'p',
          inputs: { text: 'Hello' },
        },
        {
          id: 'h',
          inputs: { text: 'Title' },
        },
      ]);

      harness.fire('insertText', range([harness.inputs.p.text, 0], [harness.inputs.h.text, 0]), 'x');

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'p',
        key: 'text',
        start: 0,
        end: 5,
      });
      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'x',
        block: 'p',
        key: 'text',
        start: 0,
      });
    });

    it('should act once although the first adapter replaces the DOM nodes the target range points at', () => {
      harness = setup([
        {
          id: 'p',
          inputs: { text: 'Hello' },
        },
        {
          id: 'h',
          inputs: { text: 'Title' },
        },
      ]);

      const live = range([harness.inputs.p.text, 0], [harness.inputs.h.text, 0]);
      const target = new StaticRange({
        startContainer: live.startContainer,
        startOffset: live.startOffset,
        endContainer: live.endContainer,
        endOffset: live.endOffset,
      });

      harness.api.text.remove.mockImplementation(() => {
        /**
         * The model-to-DOM sync replaces the text node, as a browser does
         */
        harness.inputs.p.text.replaceChildren(document.createTextNode(''));

        return 'Hello';
      });
      harness.fire('insertText', target, 'x');

      expect(harness.api.text.insert).toHaveBeenCalledTimes(1);
      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'x',
        block: 'p',
        key: 'text',
        start: 0,
      });
    });

    it('should let only the caret\'s adapter act although merging moves the caret into another block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.b.text, 0]));
      harness.api.blocks.merge.mockImplementationOnce(() => {
        select(range([harness.inputs.a.text, 5]));

        return {
          block: 'a',
          key: 'text',
          offset: 5,
        };
      });
      harness.fire('deleteContentBackward', range([harness.inputs.a.text, 4], [harness.inputs.a.text, 5]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
      expect(harness.api.text.remove).not.toHaveBeenCalled();
    });

    it('should drop the last segment, leaving several blocks to merge', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'One' },
        },
        {
          id: 'b',
          inputs: { text: 'Two' },
        },
        {
          id: 'c',
          inputs: { text: 'Three' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 0,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.c.text, 0]));

      const { index } = harness.api.blocks.merge.mock.calls[0][0] as { index: TextIndex };

      expect(index.segments.map(({ blockIndex }) => blockIndex)).toEqual([0, 1]);
    });

    it.each([
      ['the range starts later in the block', [{
        id: 'a',
        inputs: { text: 'Hello' },
      }, {
        id: 'b',
        inputs: { text: 'World' },
      }], 3],
      ['only the boundary is covered', [{
        id: 'a',
        inputs: { text: '' },
      }, {
        id: 'b',
        inputs: { text: 'World' },
      }], 0],
    ])('should keep the last segment when %s', (_, blocks, startOffset) => {
      harness = setup(blocks as FakeBlock[], {
        block: 'a',
        key: 'text',
        offset: startOffset,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, startOffset], [harness.inputs.b.text, 0]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
    });

    it('should keep the last segment when a block without text inputs lies in between', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'd',
          inputs: {},
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 0,
        removes: ['d', 'b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.b.text, 0]));

      const { index } = harness.api.blocks.merge.mock.calls[0][0] as { index: TextIndex };

      expect(index.segments.map(({ blockIndex }) => blockIndex)).toEqual([0, 2]);
    });

    it('should remove only the text when the range ends in a block without text inputs', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'd',
          inputs: {},
        },
      ]);

      const delimiter = harness.inputs.a.text.parentElement!.nextElementSibling as HTMLElement;
      const target = document.createRange();

      target.setStart(...point(harness.inputs.a.text, 2));
      target.setEnd(delimiter, 0);
      harness.fire('deleteContent', target);

      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'text',
        start: 2,
        end: 5,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.blocks.delete).not.toHaveBeenCalled();
    });
  });

  describe('cross-block delete types', () => {
    it.each(['deleteContentBackward', 'deleteContentForward', 'deleteByCut', 'deleteByDrag', 'deleteEntireSoftLine', 'insertLineBreak'])(
      'should call merge once for %s, from the adapter owning the range start, and place the caret at the junction',
      (inputType) => {
        harness = setup([
          {
            id: 'a',
            inputs: { text: 'Hello' },
          },
          {
            id: 'b',
            inputs: { text: 'World' },
          },
          {
            id: 'c',
            inputs: { text: 'Again' },
          },
        ], {
          block: 'a',
          key: 'text',
          offset: 2,
          removes: ['b', 'c'],
        });

        const selected = range([harness.inputs.a.text, 2], [harness.inputs.c.text, 3]);

        select(selected);
        harness.fire(inputType, selected);

        expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
        expect(harness.api.blocks.delete).not.toHaveBeenCalled();
        expect(harness.api.text.remove).not.toHaveBeenCalled();
        expect(harness.api.text.insert).not.toHaveBeenCalled();
        expect(harness.lastCaret()).toEqual({
          blockIndex: 0,
          dataKey: 'text',
          textRange: [2, 2],
        });
      }
    );
  });

  describe('insert types over a cross-block range', () => {
    it.each(['insertText', 'insertCompositionText', 'insertFromPaste', 'insertFromDrop', 'insertReplacementText'])(
      'should merge, then insert at the junction, for %s',
      (inputType) => {
        harness = setup([
          {
            id: 'a',
            inputs: { text: 'Hello' },
          },
          {
            id: 'b',
            inputs: { text: 'World' },
          },
        ], {
          block: 'a',
          key: 'text',
          offset: 2,
          removes: ['b'],
        });

        harness.fire(inputType, range([harness.inputs.a.text, 2], [harness.inputs.b.text, 3]), 'x');

        expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
        expect(harness.api.text.insert).toHaveBeenCalledWith({
          text: 'x',
          block: 'a',
          key: 'text',
          start: 2,
        });
        expect(harness.api.blocks.merge.mock.invocationCallOrder[0]).toBeLessThan(harness.api.text.insert.mock.invocationCallOrder[0]);
      }
    );

    it('should merge, then split at the junction for insertParagraph', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 2,
        removes: ['b'],
      });

      harness.fire('insertParagraph', range([harness.inputs.a.text, 2], [harness.inputs.b.text, 3]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
      expect(harness.api.blocks.split).toHaveBeenCalledWith({
        block: 'a',
        key: 'text',
        offset: 2,
      });
    });

    it('should insert a drag-copy at the drop point without merging or removing text', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      select(range([harness.inputs.a.text, 1], [harness.inputs.b.text, 2]));
      harness.fire('insertFromDrop', range([harness.inputs.b.text, 4]), 'lo Wo');

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'lo Wo',
        block: 'b',
        key: 'text',
        start: 4,
      });
    });
  });

  describe('moving text by dragging', () => {
    const paragraphs = (): FakeBlock[] => ['111', '222', '333'].map((text, i) => ({
      id: 'abc'[i],
      inputs: { text },
    }));
    const junction = {
      block: 'a',
      key: 'text',
      offset: 1,
      removes: ['b'],
    };

    /**
     * Drags from "1|11" to "22|2" and drops at a position
     * @param to - input and offset of the drop point
     */
    const move = (to: [HTMLElement, number]): void => {
      harness.fire('deleteByDrag', range([harness.inputs.a.text, 1], [harness.inputs.b.text, 2]), '', {
        range: range(to),
        data: 'XY',
      });
    };

    /**
     * Segments passed to a range method of the API
     * @param method - stubbed method
     */
    const segmentsOf = (method: jest.Mock): unknown => (method.mock.calls[0][0] as { index: TextIndex }).index.segments;

    it('should insert at the drop point before merging, and put the caret after the text', () => {
      harness = setup(paragraphs(), junction);
      move([harness.inputs.c.text, 3]);

      expect(harness.api.text.insert).toHaveBeenCalledTimes(1);
      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'XY',
        block: 'c',
        key: 'text',
        start: 3,
      });
      expect(harness.api.text.insert.mock.invocationCallOrder[0]).toBeLessThan(harness.api.blocks.merge.mock.invocationCallOrder[0]);
      expect(segmentsOf(harness.api.blocks.merge)).toMatchObject([{ textRange: [1, 3] }, { textRange: [0, 2] }]);
      expect(harness.lastCaret()).toEqual({
        blockIndex: 1,
        dataKey: 'text',
        textRange: [5, 5],
      });
    });

    it('should insert into the merged block when the text is dropped into the rest of the end block', () => {
      harness = setup(paragraphs(), junction);
      harness.api.text.get.mockReturnValue('12');
      move([harness.inputs.b.text, 3]);

      expect(harness.api.text.insert).toHaveBeenCalledTimes(1);
      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'XY',
        block: 'a',
        key: 'text',
        start: 2,
      });
      expect(harness.api.blocks.merge.mock.invocationCallOrder[0]).toBeLessThan(harness.api.text.insert.mock.invocationCallOrder[0]);
      expect(segmentsOf(harness.api.blocks.merge)).toMatchObject([{ textRange: [1, 3] }, { textRange: [0, 2] }]);
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [4, 4],
      });
    });

    it('should insert at the end of the merged text when the end block exported less than it had', () => {
      harness = setup(paragraphs(), junction);
      harness.api.text.get.mockReturnValue('1');
      move([harness.inputs.b.text, 3]);

      expect(harness.api.text.insert).toHaveBeenCalledWith(expect.objectContaining({
        block: 'a',
        start: 1,
      }));
      expect(harness.lastCaret()).toMatchObject({ textRange: [3, 3] });
    });

    it.each([0, 1])('should shift the removed range when the text is dropped before it, at offset %i of the start block', (offset) => {
      harness = setup(paragraphs(), junction);
      move([harness.inputs.a.text, offset]);

      expect(harness.api.text.insert).toHaveBeenCalledWith(expect.objectContaining({
        block: 'a',
        start: offset,
      }));
      expect(segmentsOf(harness.api.blocks.merge)).toMatchObject([{ textRange: [3, 5] }, { textRange: [0, 2] }]);
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [offset + 2, offset + 2],
      });
    });

    it('should do nothing when the text is dropped inside the dragged range', () => {
      harness = setup(paragraphs());
      harness.fire('deleteByDrag', range([harness.inputs.a.text, 1], [harness.inputs.c.text, 2]), '', {
        range: range([harness.inputs.b.text, 0]),
        data: 'XY',
      });

      expect(harness.api.text.insert).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should do nothing when the text is dropped outside the inputs', () => {
      harness = setup(paragraphs());

      const outside = document.createRange();

      outside.setStart(document.body, 0);
      harness.fire('deleteByDrag', range([harness.inputs.a.text, 1], [harness.inputs.b.text, 2]), '', {
        range: outside,
        data: 'XY',
      });

      expect(harness.api.text.insert).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should keep the blocks apart when the text is dropped into an end block with several inputs', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: '111' },
        },
        {
          id: 'b',
          inputs: {
            text: '222',
            caption: 'cap',
          },
        },
      ]);
      move([harness.inputs.b.caption, 1]);

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(segmentsOf(harness.api.blocks.removeRange)).toMatchObject([{ textRange: [1, 3] }, { textRange: [0, 2] }]);
      expect(harness.lastCaret()).toEqual({
        blockIndex: 1,
        dataKey: 'caption',
        textRange: [3, 3],
      });
    });

    it.each([
      ['before', 0, [3, 5], 2],
      ['after', 5, [1, 3], 5],
    ])('should move text within one input to a point %s it', (_, offset, [start, end], caret) => {
      harness = setup([{
        id: 'a',
        inputs: { text: 'Hello' },
      }]);

      const input = harness.inputs.a.text;

      harness.fire('deleteByDrag', range([input, 1], [input, 3]), '', {
        range: range([input, offset]),
        data: 'el',
      });

      expect(harness.api.text.insert).toHaveBeenCalledWith(expect.objectContaining({ start: offset }));
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'text',
        start,
        end,
      });
      expect(harness.lastCaret()).toMatchObject({ textRange: [caret, caret] });
    });

    it('should move text to an earlier input of the same block', () => {
      harness = setup([{
        id: 'a',
        inputs: {
          title: 'Title',
          body: 'Body',
        },
      }]);

      const { title, body } = harness.inputs.a;

      harness.fire('deleteByDrag', range([body, 1], [body, 3]), '', {
        range: range([title, 5]),
        data: 'od',
      });

      expect(harness.api.text.insert).toHaveBeenCalledWith(expect.objectContaining({
        key: 'title',
        start: 5,
      }));
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'body',
        start: 1,
        end: 3,
      });
      expect(harness.lastCaret()).toMatchObject({
        dataKey: 'title',
        textRange: [7, 7],
      });
    });
  });

  describe('collapsed caret at a block edge', () => {
    it.each(BACKWARD)('should merge the block into the previous one for %s at its start', (inputType) => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.b.text, 0]));
      harness.fire(inputType, range([harness.inputs.a.text, 3], [harness.inputs.b.text, 1]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
      expect(harness.api.blocks.merge).toHaveBeenCalledWith({ block: 'b' });
      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [5, 5],
      });
    });

    it.each(FORWARD)('should merge the next block into it for %s at its end', (inputType) => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.a.text, 5]));
      harness.fire(inputType, range([harness.inputs.b.text, 0], [harness.inputs.b.text, 2]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
      expect(harness.api.blocks.merge).toHaveBeenCalledWith({ block: 'b' });
      expect(harness.api.text.remove).not.toHaveBeenCalled();
    });

    it('should take the first input from getTextKeys, not from the order inputs were attached in', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: {
            first: 'One',
            second: 'Two',
          },
          attachOrder: ['second', 'first'],
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.b.second, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.b.second, 0]));

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 1,
        dataKey: 'first',
        textRange: [3, 3],
      });

      select(range([harness.inputs.b.first, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.b.first, 0]));

      expect(harness.api.blocks.merge).toHaveBeenCalledWith({ block: 'b' });
    });

    it('should remove a previous block without text inputs and re-set the caret in its own block', () => {
      harness = setup([
        {
          id: 'd',
          inputs: {},
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      select(range([harness.inputs.b.text, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.b.text, 0], [harness.inputs.b.text, 1]));

      expect(harness.api.blocks.delete).toHaveBeenCalledWith({ block: 'd' });
      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [0, 0],
      });
    });

    it('should remove a next block without text inputs and keep the caret in place', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'd',
          inputs: {},
        },
      ]);

      select(range([harness.inputs.a.text, 5]));
      harness.fire('deleteContentForward', range([harness.inputs.a.text, 4], [harness.inputs.a.text, 5]));

      expect(harness.api.blocks.delete).toHaveBeenCalledWith({ block: 'd' });
      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [5, 5],
      });
    });

    it('should merge a next block that has text in the model but has not rendered', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
          rendered: false,
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.a.text, 5]));
      harness.fire('deleteContentForward', range([harness.inputs.a.text, 5]));

      expect(harness.api.blocks.merge).toHaveBeenCalledWith({ block: 'b' });
      expect(harness.api.blocks.delete).not.toHaveBeenCalled();
    });

    it('should do nothing at the start of the first block or the end of the last block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      select(range([harness.inputs.a.text, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.a.text, 0]));
      select(range([harness.inputs.b.text, 5]));
      harness.fire('deleteContentForward', range([harness.inputs.b.text, 5]));

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.blocks.delete).not.toHaveBeenCalled();
      expect(harness.api.text.remove).not.toHaveBeenCalled();
    });

    it('should remove the character before a caret that is not at an edge', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      select(range([harness.inputs.b.text, 2]));
      harness.fire('deleteContentBackward', range([harness.inputs.b.text, 1], [harness.inputs.b.text, 2]));

      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'b',
        key: 'text',
        start: 1,
        end: 2,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should treat a caret anchored on the input element after its text as the end of the input', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });
      const { a, b } = harness.inputs;

      document.getSelection()!.collapse(b.text, b.text.childNodes.length);
      harness.fire('deleteContentBackward', range([b.text, 4], [b.text, 5]));

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'b',
        key: 'text',
        start: 4,
        end: 5,
      });

      document.getSelection()!.collapse(a.text, a.text.childNodes.length);
      harness.fire('deleteContentForward', range([a.text, 5]));

      expect(harness.api.blocks.merge).toHaveBeenCalledWith({ block: 'b' });
    });
  });

  describe('caret after text is added to the model', () => {
    const caretOf = (index: Index | null, userId = 'user'): unknown => ({
      index,
      userId,
      update: jest.fn(),
    });
    const textIndex = (offset: number): TextIndex => Index.text([
      {
        blockIndex: 0,
        dataKey: createDataKey('text'),
        textRange: [offset, offset],
      },
    ]);

    /**
     * Sends a text added event to the adapters, as the model does
     * @param caret - what the API returns as the caret of the user who made the change
     * @param userId - user who made the change
     */
    const addText = (caret: unknown, userId = 'user'): void => {
      const { selection, document: documentApi } = harness.api as unknown as Record<string, Record<string, jest.Mock>>;

      selection.getCaret.mockReturnValue(caret);
      documentApi.onUpdate.mock.calls.forEach(([listener]) => {
        (listener as (event: unknown) => void)(new TextAddedEvent(textIndex(5), '!', userId));
      });
    };
    const updateOf = (caret: unknown): unknown => (caret as { update: jest.Mock }).update;

    beforeEach(() => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
      ]);
      document.getSelection()!.removeAllRanges();
    });

    it('should not give a caret to the current user who has none and whose selection is outside the editor', () => {
      const caret = caretOf(null);

      addText(caret);

      expect(harness.inputs.a.text.textContent).toBe('Hello!');
      expect(updateOf(caret)).not.toHaveBeenCalled();
    });

    it('should set the caret when the current user has a text caret', () => {
      const caret = caretOf(textIndex(1));

      addText(caret);

      expect(updateOf(caret)).toHaveBeenCalledWith(textIndex(6));
    });

    it('should set the caret when only the DOM selection is in the editor', () => {
      const caret = caretOf(null);

      select(range([harness.inputs.a.text, 0]));
      addText(caret);

      expect(updateOf(caret)).toHaveBeenCalledTimes(1);
    });

    it('should set the caret of another user, who has no DOM selection here', () => {
      const caret = caretOf(null, 'other');

      addText(caret, 'other');

      expect(updateOf(caret)).toHaveBeenCalledTimes(1);
    });
  });

  describe('edges between inputs of one block', () => {
    it('should move the caret to the end of the previous input on Backspace', () => {
      harness = setup([{
        id: 'p',
        inputs: {
          title: 'Title',
          text: 'Body',
        },
      }]);

      select(range([harness.inputs.p.text, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.p.title, 4], [harness.inputs.p.title, 5]));

      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'title',
        textRange: [5, 5],
      });
    });

    it('should move the caret to the start of the next input on Delete', () => {
      harness = setup([{
        id: 'p',
        inputs: {
          title: 'Title',
          text: 'Body',
        },
      }]);

      select(range([harness.inputs.p.title, 5]));
      harness.fire('deleteContentForward', range([harness.inputs.p.text, 0], [harness.inputs.p.text, 1]));

      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [0, 0],
      });
    });
  });

  describe('when merge removes the acting adapter\'s block', () => {
    it('should place the caret at the returned block after Backspace at a block start', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 5,
        removes: ['b'],
      });

      select(range([harness.inputs.b.text, 0]));
      harness.fire('deleteContentBackward', range([harness.inputs.b.text, 0]));

      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [5, 5],
      });
    });

    it('should insert into the returned block when a range starting in an empty block is typed over', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: '' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'b',
        key: 'text',
        offset: 0,
        removes: ['a'],
      });

      harness.fire('insertText', range([harness.inputs.a.text, 0], [harness.inputs.b.text, 2]), 'x');

      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'x',
        block: 'b',
        key: 'text',
        start: 0,
      });
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [0, 0],
      });
    });

    it('should split the returned block on Enter over a range starting in an empty block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: '' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'b',
        key: 'text',
        offset: 0,
        removes: ['a'],
      });

      harness.fire('insertParagraph', range([harness.inputs.a.text, 0], [harness.inputs.b.text, 2]));

      expect(harness.api.blocks.split).toHaveBeenCalledWith({
        block: 'b',
        key: 'text',
        offset: 0,
      });
    });
  });

  describe('other input types and selections', () => {
    /**
     * Two paragraphs, "Hello" and "World"
     * @param mergeResult - what the stub merge returns
     */
    const twoParagraphs = (mergeResult?: Parameters<typeof setup>[1]): Harness => setup([
      {
        id: 'a',
        inputs: { text: 'Hello' },
      },
      {
        id: 'b',
        inputs: { text: 'World' },
      },
    ], mergeResult);

    it('should ignore formatting input types over a cross-block range', () => {
      harness = twoParagraphs();

      harness.fire('formatBold', range([harness.inputs.a.text, 1], [harness.inputs.b.text, 2]));

      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should remove only the caret block\'s part of a word delete reaching into the previous block', () => {
      harness = twoParagraphs();

      select(range([harness.inputs.b.text, 2]));
      harness.fire('deleteWordBackward', range([harness.inputs.a.text, 3], [harness.inputs.b.text, 2]));

      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'b',
        key: 'text',
        start: 0,
        end: 2,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should remove only the caret input\'s part of a word delete reaching into the previous input of its block', () => {
      harness.destroy();
      harness = setup([
        {
          id: 'a',
          inputs: {
            title: 'Some title',
            body: '  foo',
          },
        },
      ]);
      const { title, body } = harness.inputs.a;

      select(range([body, 2]));
      harness.fire('deleteWordBackward', range([title, 5], [body, 2]));

      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'body',
        start: 0,
        end: 2,
      });
    });

    it('should do nothing when the caret is not at an edge and the target range is in another block', () => {
      harness = twoParagraphs();

      select(range([harness.inputs.b.text, 2]));
      harness.fire('deleteWordBackward', range([harness.inputs.a.text, 3], [harness.inputs.a.text, 5]));

      expect(harness.api.text.remove).not.toHaveBeenCalled();
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should do nothing for a target range outside every input', () => {
      harness = twoParagraphs();

      const outside = document.createElement('p');

      outside.textContent = 'Outside';
      document.body.append(outside);
      harness.fire('insertText', range([outside, 1], [outside, 3]), 'x');
      outside.remove();

      expect(harness.api.text.insert).not.toHaveBeenCalled();
      expect(harness.api.text.remove).not.toHaveBeenCalled();
    });

    it('should insert at a collapsed caret at the end of a block without merging or moving the caret', () => {
      harness = twoParagraphs();

      select(range([harness.inputs.a.text, 5]));
      harness.fire('insertText', range([harness.inputs.a.text, 5]), 'x');

      expect(harness.api.text.insert).toHaveBeenCalledWith({
        text: 'x',
        block: 'a',
        key: 'text',
        start: 5,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.lastCaret()).toBeUndefined();
    });

    it('should remove a range without inserting anything for a paste whose data is not text', () => {
      harness = twoParagraphs();

      harness.fire('insertFromPaste', range([harness.inputs.a.text, 1], [harness.inputs.a.text, 3]));

      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.insert).not.toHaveBeenCalled();
    });

    it('should remove a range without inserting anything for a paste without text', () => {
      harness = twoParagraphs();

      harness.fire('insertFromPaste', range([harness.inputs.a.text, 1], [harness.inputs.a.text, 3]), '');

      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.insert).not.toHaveBeenCalled();
    });

    it('should remove a selection that starts at a block edge instead of merging', () => {
      harness = twoParagraphs();

      const selected = range([harness.inputs.b.text, 0], [harness.inputs.b.text, 3]);

      select(selected);
      harness.fire('deleteContentBackward', selected);

      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'b',
        key: 'text',
        start: 0,
        end: 3,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should remove the next character on Delete in the middle of a block', () => {
      harness = twoParagraphs();

      select(range([harness.inputs.a.text, 2]));
      harness.fire('deleteContentForward', range([harness.inputs.a.text, 2], [harness.inputs.a.text, 3]));

      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'text',
        start: 2,
        end: 3,
      });
      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
    });

    it('should move the caret to the start of the new block after a split', async () => {
      harness = twoParagraphs();

      harness.fire('insertParagraph', range([harness.inputs.a.text, 2]));
      await new Promise(resolve => requestAnimationFrame(resolve));

      expect(harness.lastCaret()).toEqual({
        blockIndex: 1,
        dataKey: 'text',
        textRange: [0, 0],
      });
    });

    it('should move the caret to the first input of the new block when it has no input with the split key', async () => {
      harness = setup([
        {
          id: 'a',
          inputs: {
            title: 'Title',
            body: 'Body',
          },
        },
        {
          id: 'b',
          inputs: { text: 'itle' },
        },
      ]);

      harness.fire('insertParagraph', range([harness.inputs.a.title, 1]));
      await new Promise(resolve => requestAnimationFrame(resolve));

      expect(harness.lastCaret()).toEqual({
        blockIndex: 1,
        dataKey: 'text',
        textRange: [0, 0],
      });
    });
  });

  describe('next-input rule edge cases', () => {
    it('should keep a last segment that is not collapsed', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 0,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.b.text, 2]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
    });

    it('should drop a last segment at the start of a later input of the next block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'b',
          inputs: {
            title: 'Title',
            body: 'Body',
          },
        },
      ], {
        block: 'a',
        key: 'text',
        offset: 0,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.b.body, 0]));

      const { index } = harness.api.blocks.merge.mock.calls[0][0] as { index: TextIndex };

      expect(index.segments.map(({ dataKey }) => dataKey)).toEqual(['text', 'title']);
    });

    it('should drop the last segment when the range starts at offset 0 of a later input of its block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: {
            title: 'Title',
            body: 'Body',
          },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ]);

      harness.fire('deleteContent', range([harness.inputs.a.body, 0], [harness.inputs.b.text, 0]));

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.text.remove).toHaveBeenCalledTimes(1);
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'body',
        start: 0,
        end: 4,
      });
      expect(harness.lastCaret()).toEqual({
        blockIndex: 0,
        dataKey: 'body',
        textRange: [0, 0],
      });
    });

    it('should keep the last segment when the range starts in the middle of a later input of its block', () => {
      harness = setup([
        {
          id: 'a',
          inputs: {
            title: 'Title',
            body: 'Body',
          },
        },
        {
          id: 'b',
          inputs: { text: 'World' },
        },
      ], {
        block: 'a',
        key: 'body',
        offset: 1,
        removes: ['b'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.body, 1], [harness.inputs.b.text, 0]));

      expect(harness.api.blocks.merge).toHaveBeenCalledTimes(1);
    });

    it('should drop the last segment when some, not all, remaining segments are collapsed', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: '' },
        },
        {
          id: 'b',
          inputs: { text: 'Two' },
        },
        {
          id: 'c',
          inputs: { text: 'Three' },
        },
      ], {
        block: 'b',
        key: 'text',
        offset: 0,
        removes: ['a'],
      });

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.c.text, 0]));

      const { index } = harness.api.blocks.merge.mock.calls[0][0] as { index: TextIndex };

      expect(index.segments.map(({ blockIndex }) => blockIndex)).toEqual([0, 1]);
    });

    it('should drop the last segment over an unrendered text block in between', () => {
      harness = setup([
        {
          id: 'a',
          inputs: { text: 'Hello' },
        },
        {
          id: 'u',
          inputs: { text: 'Unrendered' },
          rendered: false,
        },
        {
          id: 'c',
          inputs: { text: 'Three' },
        },
      ]);

      harness.fire('deleteContent', range([harness.inputs.a.text, 0], [harness.inputs.c.text, 0]));

      expect(harness.api.blocks.merge).not.toHaveBeenCalled();
      expect(harness.api.text.remove).toHaveBeenCalledWith({
        block: 'a',
        key: 'text',
        start: 0,
        end: 5,
      });
    });
  });
});
