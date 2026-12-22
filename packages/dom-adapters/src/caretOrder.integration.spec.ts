/* @jest-environment jsdom */
/* eslint-disable @typescript-eslint/no-magic-numbers */
import 'reflect-metadata';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
// eslint-disable-next-line n/no-unpublished-import -- dev dependency, the specs aren't published
import { EditorJSModel } from '@editorjs/model';
import { createBlockId, createDataKey, EventBus, EventType, Index } from '@editorjs/sdk';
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
    },
    text: {
      get: () => model.getText(0, TEXT),
      getFragments: () => model.getFragments(0, TEXT),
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
});
