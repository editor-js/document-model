/* @jest-environment jsdom */
/* eslint-disable @typescript-eslint/no-magic-numbers */
import 'reflect-metadata';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
// eslint-disable-next-line n/no-unpublished-import -- dev dependency, the specs aren't published
import { EditorJSModel } from '@editorjs/model';
import { CoreEventType, createBlockId, createDataKey, createInlineToolName, DataNodeAddedEvent, EventBus, EventType, Index } from '@editorjs/sdk';
import type { BlockId, EditorAPI, EditorjsPluginParams, ModelEvents } from '@editorjs/sdk';

/**
 * The DOM helpers package ships extensionless ESM imports that Node can't resolve
 */
jest.unstable_mockModule('@editorjs/dom', () => ({
  isNativeInput: jest.fn(() => false),
}));

const { DOMAdapters } = await import('./index.js');

const USER = 'user';
const BLOCK_ID = createBlockId('block');
const TEXT = createDataKey('text');

/**
 * Position the adapters pass to the API
 */
interface TextPosition {
  block: BlockId;
  key: string;
  start?: number;
  end?: number;
}

/**
 * Serialized block with a text input
 * @param id - block id
 * @param value - text of the input
 */
const paragraph = (id: string, value: string): never => ({
  id: createBlockId(id),
  name: 'paragraph',
  data: {
    text: {
      $t: 't',
      value,
      fragments: [],
    },
  },
}) as never;

/**
 * Wires the API members the adapters use to a real model
 * @param model - document model
 */
function createAPI(model: EditorJSModel): EditorAPI {
  /**
   * Subscribes to a model event and returns the unsubscriber
   * @param type - event type
   * @param callback - event listener
   */
  const subscribe = (type: EventType, callback: (event: never) => void): () => void => {
    model.addEventListener(type as EventType.Changed, callback as (event: ModelEvents) => void);

    return () => model.removeEventListener(type, callback as unknown as EventListener);
  };

  return {
    blocks: {
      getIdByIndex: (index: number) => model.getBlockId(index),
      getIndexById: (id: BlockId) => model.getBlockIndexById(id),
      getData: ({ block, key }: TextPosition) => model.getDataNode(block, key),
    },
    text: {
      get: ({ block }: TextPosition) => model.getText(block, TEXT),
      getFragments: ({ block, start, end }: TextPosition) => model.getFragments(block, TEXT, start, end),
    },
    selection: {
      createCaret: (userId: string) => model.createCaret(userId),
      getCaret: (userId: string) => model.getCaret(userId),
      onCaretUpdate: (callback: () => void) => subscribe(EventType.CaretManagerUpdated, callback),
    },
    document: {
      onUpdate: (callback: () => void) => subscribe(EventType.Changed, callback),
    },
  } as unknown as EditorAPI;
}

/**
 * Creates the adapters in a holder added to the page, with a bold tool loaded
 * @param model - document model
 */
function createAdapters(model: EditorJSModel): {
  adapters: InstanceType<typeof DOMAdapters>;
  createInput: (id: string) => {
    input: HTMLElement;
    attach: () => void;
    onKeyAdded: (callback: () => void) => void;
  };
} {
  const holder = document.createElement('div');
  const eventBus = new EventBus();

  document.body.append(holder);

  const adapters = new DOMAdapters({
    config: {
      holder,
      userId: USER,
    },
    api: createAPI(model),
    eventBus,
  } as unknown as EditorjsPluginParams);

  eventBus.dispatchEvent(Object.assign(new Event(`core:${CoreEventType.ToolLoaded}`), {
    detail: {
      tool: {
        name: 'bold',
        isInline: () => true,
        create: () => ({ createWrapper: () => document.createElement('b') }),
      },
    },
  }));

  return {
    adapters,
    createInput: (id) => {
      const input = document.createElement('div');
      const adapter = adapters.createBlockToolAdapter(createBlockId(id), 'paragraph') as unknown as EventTarget & {
        setInput: (key: string, input: HTMLElement) => void;
      };

      holder.append(input);

      return {
        input,
        attach: () => adapter.setInput('text', input),
        onKeyAdded: callback => adapter.addEventListener('adapter:updated', callback),
      };
    },
  };
}

describe('[Integration tests] Text and caret changes made by a model listener', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('should update the DOM text before restoring the selection', () => {
    const model = new EditorJSModel(USER, { identifier: 'doc' });

    model.initializeDocument({
      blocks: [{
        id: BLOCK_ID,
        name: 'paragraph',
        data: {
          text: {
            $t: 't',
            value: '',
            fragments: [],
          },
        },
      }] as never,
    });

    /**
     * Subscribed before the adapters, as the integrator's `onModelUpdate` is
     */
    model.addEventListener(EventType.Changed, () => {
      model.insertText(USER, 0, TEXT, 'bc', 1);
      model.getCaret(USER)!.update(Index.text([{
        blockIndex: 0,
        dataKey: TEXT,
        textRange: [3, 3],
      }]));
    }, { once: true });

    const holder = document.createElement('div');
    const input = document.createElement('div');

    holder.append(input);
    document.body.append(holder);

    const adapters = new DOMAdapters({
      config: {
        holder,
        userId: USER,
      },
      api: createAPI(model),
      eventBus: new EventBus(),
    } as unknown as EditorjsPluginParams);
    const blockAdapter = adapters.createBlockToolAdapter(BLOCK_ID, 'paragraph') as unknown as {
      setInput: (key: string, input: HTMLElement) => void;
    };

    blockAdapter.setInput('text', input);

    const selection = document.getSelection()!;
    const textOnRestore: (string | null)[] = [];
    const addRange = selection.addRange.bind(selection);

    jest.spyOn(selection, 'addRange').mockImplementation((range) => {
      textOnRestore.push(input.textContent);
      addRange(range);
    });

    model.insertText(USER, 0, TEXT, 'a', 0);

    expect(input.textContent).toBe('abc');
    expect(textOnRestore.length).toBeGreaterThan(0);
    expect(new Set(textOnRestore)).toEqual(new Set(['abc']));
    expect([selection.anchorNode?.textContent, selection.anchorOffset]).toEqual(['abc', 3]);

    adapters.destroy();
  });

  it('should render text added before the input was attached only once', async () => {
    const model = new EditorJSModel(USER, { identifier: 'doc' });

    model.addEventListener(EventType.Changed, (event: ModelEvents) => {
      if (event instanceof DataNodeAddedEvent) {
        model.insertText(USER, 0, TEXT, 'abc', 0);
      }
    });

    const { adapters, createInput } = createAdapters(model);

    model.addBlock(USER, paragraph('a', ''));

    const { input, attach, onKeyAdded } = createInput('a');

    onKeyAdded(attach);
    await Promise.resolve();

    expect(input.textContent).toBe('abc');

    /**
     * Later edits are applied to the rendered text as usual
     */
    await Promise.resolve();
    model.insertText(USER, 0, TEXT, '!', 3);

    expect(input.textContent).toBe('abc!');

    adapters.destroy();
  });

  it('should apply a queued text change to its own block when the block has moved since', () => {
    const model = new EditorJSModel(USER, { identifier: 'doc' });

    model.initializeDocument({ blocks: [paragraph('a', 'A'), paragraph('b', 'B')] });

    model.addEventListener(EventType.Changed, () => {
      model.insertText(USER, 1, TEXT, 'x', 0);
      model.addBlock(USER, paragraph('c', 'C'), 0);
    }, { once: true });

    const { adapters, createInput } = createAdapters(model);
    const first = createInput('a');
    const second = createInput('b');

    first.attach();
    second.attach();

    model.createCaret(USER);
    model.setProperty(USER, 'readOnly', true);

    expect([first.input.textContent, second.input.textContent]).toEqual(['A', 'xB']);
    /**
     * The caret follows the block to its new position
     */
    expect(model.getCaret(USER)?.index).toMatchObject({ blockIndex: 2 });

    adapters.destroy();
  });

  it.each([true, false])('should render text formatted and then edited by a listener (attached in the same task: %s)', async (isSameTask) => {
    const model = new EditorJSModel(USER, { identifier: 'doc' });

    model.initializeDocument({ blocks: [paragraph('a', '**bold*')] });
    await Promise.resolve();

    model.addEventListener(EventType.Changed, () => {
      model.format(USER, 0, TEXT, createInlineToolName('bold'), 2, 6);
      model.removeText(USER, 0, TEXT, 6, 8);
      model.removeText(USER, 0, TEXT, 0, 2);
    }, { once: true });

    const { adapters, createInput } = createAdapters(model);
    const { input, attach } = createInput('a');

    attach();

    if (!isSameTask) {
      await Promise.resolve();
    }

    model.insertText(USER, 0, TEXT, '*', 7);

    expect(model.getText(0, TEXT)).toBe('bold');
    expect(input.innerHTML).toBe('<b>bold</b>');

    const selection = document.getSelection()!;

    expect([selection.anchorNode?.textContent, selection.anchorOffset]).toEqual(['bold', 4]);

    adapters.destroy();
  });
});
