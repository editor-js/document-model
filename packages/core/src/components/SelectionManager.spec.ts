/* eslint-disable @typescript-eslint/no-magic-numbers, jsdoc/require-jsdoc,@typescript-eslint/naming-convention */

import { jest } from '@jest/globals';
import type { CoreConfigValidated, CaretManagerEvents, InlineToolName, FormattingAction } from '@editorjs/sdk';
import type { InlineFragment } from '@editorjs/sdk';
// @ts-expect-error -- type imports
import type { EventType, Index } from '@editorjs/sdk';

// Register ESM mocks before importing the module under test
jest.unstable_mockModule('@editorjs/model', () => {
  const EditorJSModel = jest.fn(() => ({
    addEventListener: jest.fn(),
    getFragments: jest.fn(() => []),
    getCaret: jest.fn(() => undefined),
    format: jest.fn(),
    unformat: jest.fn(),
    serialized: { blocks: [] },
    length: 10,
    getDataNode: () => ({ value: 'some text' }),
  }));

  return {
    EditorJSModel,
  };
});

jest.unstable_mockModule('@editorjs/sdk', () => {
  return {
    CoreEventType: { ToolLoaded: 'tool-loaded' },
    SelectionChangedCoreEvent: jest.fn(function (this: { detail: unknown }, detail: unknown) {
      this.detail = detail;
    }),
    EventBus: jest.fn(() => ({ dispatchEvent: jest.fn() })),
    IndexError: class IndexError extends Error {},
    CaretManagerCaretUpdatedEvent: function (
      this: { detail: Record<string, unknown> },
      detail: Record<string, unknown>
    ): void {
      this.detail = detail;
    },
    Index: { parse: jest.fn() },
    EventType: { CaretManagerUpdated: 'caret-updated' },
    createInlineToolData: (data: Record<string, unknown>) => data,
    createInlineToolName: (name: string) => name,
    FormattingAction: {
      Format: 'format',
      Unformat: 'unformat',
    },
    TextIndex: class TextIndex {},
    BlockIndex: class BlockIndex {},
  };
});

jest.unstable_mockModule('../tools/ToolsManager', () => ({
  default: jest.fn(() => ({
    inlineTools: new Map(),
  })),
}));

const { EditorJSModel } = await import('@editorjs/model');
const { CaretManagerCaretUpdatedEvent, EventType, Index, SelectionChangedCoreEvent, EventBus, TextIndex, BlockIndex } = await import('@editorjs/sdk');
const ToolsManager = (await import('../tools/ToolsManager')).default;
const { SelectionManager } = await import('./SelectionManager.js');

describe('SelectionManager', () => {
  // @ts-expect-error - Mocked instance
  const model = new EditorJSModel();

  let caretEventsListener: (e: CustomEvent) => void;

  model.addEventListener = (type: EventType, callback: (e: Event) => void) => {
    if (type === EventType.CaretManagerUpdated) {
      caretEventsListener = callback;
    }
  };

  const eventBus = new EventBus();

  // @ts-expect-error - Mocked instance
  const toolsManager = new ToolsManager();

  const selectionManager = new SelectionManager(
    { userId: 'user' } as unknown as CoreConfigValidated,
    model,
    eventBus,
    toolsManager
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  describe('Caret Events handling', () => {
    it('should ignore caret events of other users', () => {
      const event = new CaretManagerCaretUpdatedEvent({
        userId: 'another-user',
        index: null,
      });

      caretEventsListener(event);

      expect(eventBus.dispatchEvent).not.toHaveBeenCalled();
    });

    it('should dispatch empty selection info when index is null', () => {
      const event = new CaretManagerCaretUpdatedEvent({
        userId: 'user',
        index: null,
      });

      caretEventsListener(event);

      expect(model.getFragments).not.toHaveBeenCalled();
      expect(SelectionChangedCoreEvent).toHaveBeenCalledWith(expect.objectContaining({
        index: null,
        fragments: [],
        availableInlineTools: expect.any(Array),
      }));
      expect(eventBus.dispatchEvent).toHaveBeenCalled();
    });

    it('should dispatch selection with empty fragments when parsed index is incomplete', () => {
      const event = new CaretManagerCaretUpdatedEvent({
        userId: 'user',
        index: 'serialized',
      });

      jest.spyOn(Index, 'parse').mockReturnValue({
        blockIndex: 1,
        getTextSegments() {
          return [];
        },
      } as unknown as Index);

      caretEventsListener(event);

      expect(model.getFragments).not.toHaveBeenCalled();
      expect(SelectionChangedCoreEvent).toHaveBeenCalledWith(expect.objectContaining({
        fragments: [],
      }));
    });

    it('should dispatch selection with fragments when parsed index has text range', () => {
      const fragments = [{ tool: 'bold' }] as InlineFragment[];

      jest.spyOn(model, 'getFragments').mockReturnValue(fragments);

      const event = new CaretManagerCaretUpdatedEvent({
        userId: 'user',
        index: 'serialized',
      });

      const segment = {
        blockIndex: 1,
        dataKey: 'text',
        textRange: [1, 3],
      };

      jest.spyOn(Index, 'parse').mockReturnValue(Object.assign(new (TextIndex as unknown as new () => object)(), {
        ...segment,
        getTextSegments() {
          return [segment];
        },
      }) as unknown as Index);

      caretEventsListener(event);

      expect(model.getFragments).toHaveBeenCalledWith(1, 'text', 1, 3);
      expect(SelectionChangedCoreEvent).toHaveBeenCalledWith(expect.objectContaining({
        fragments,
      }));
      expect(eventBus.dispatchEvent).toHaveBeenCalled();
    });

    it.each([
      ['block', 10, [0, 0]],
      ['text', 1, [5, 10]],
    ])('should dispatch selection without fragments when the selected %s no longer exists', (_name, blockIndex, textRange) => {
      const segment = {
        blockIndex,
        dataKey: 'text',
        textRange,
      };

      jest.spyOn(Index, 'parse').mockReturnValue(Object.assign(new (TextIndex as unknown as new () => object)(), {
        getTextSegments: () => [segment],
      }) as unknown as Index);

      caretEventsListener(new CaretManagerCaretUpdatedEvent({
        userId: 'user',
        index: 'serialized',
      }));

      expect(model.getFragments).not.toHaveBeenCalled();
      expect(SelectionChangedCoreEvent).toHaveBeenCalledWith(expect.objectContaining({ fragments: [] }));
      expect(eventBus.dispatchEvent).toHaveBeenCalled();
    });

    it('should ignore unknown caret manager event types', () => {
      caretEventsListener({
        detail: {
          userId: 'user',
        },
      } as CaretManagerEvents);

      expect(SelectionChangedCoreEvent).not.toHaveBeenCalled();
      expect(eventBus.dispatchEvent).not.toHaveBeenCalled();
    });

    it('should include inline tools from toolsManager in availableInlineTools', () => {
      const toolInstance = { render: jest.fn() };
      const facadeMock = { create: jest.fn(() => toolInstance) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['italic', facadeMock]]);

      const event = new CaretManagerCaretUpdatedEvent({
        userId: 'user',
        index: 'serialized',
      });

      jest.spyOn(model, 'getFragments').mockReturnValue([]);
      jest.spyOn(Index, 'parse').mockReturnValue({
        blockIndex: 1,
        dataKey: 'text',
        textRange: [1, 3],
        getTextSegments() {
          return [{
            blockIndex: 1,
            dataKey: 'text',
            textRange: [1, 3],
          }];
        },
      } as unknown as Index);

      caretEventsListener(event);

      const callArg = ((SelectionChangedCoreEvent as jest.MockedClass<typeof SelectionChangedCoreEvent>).mock.calls[0][0] as unknown) as { availableInlineTools: unknown[] };

      expect(callArg.availableInlineTools).toContain(facadeMock);
    });
  });

  describe('.applyInlineTool()', () => {
    it('should throw when caret is not set', () => {
      jest.spyOn(model, 'getCaret').mockReturnValue(undefined);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow();
    });

    it('should throw when caret index is null', () => {
      jest.spyOn(model, 'getCaret').mockReturnValue({ index: null } as unknown as ReturnType<typeof model.getCaret>);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow();
    });

    it('should throw when caret has no text segments', () => {
      const indexMock = { getTextSegments: jest.fn(() => []) };

      jest.spyOn(model, 'getCaret').mockReturnValue({ index: indexMock } as unknown as ReturnType<typeof model.getCaret>);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow();
    });

    it('should throw when tool is not found', () => {
      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret').mockReturnValue({ index: indexMock } as unknown as ReturnType<typeof model.getCaret>);
      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map();

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow('SelectionManager[applyInlineTool]: tool bold is not attached');
    });

    it('should call model.format when tool getFormattingOptions returns Format action', () => {
      const mockFormat = jest.spyOn(model, 'format').mockImplementation(() => undefined);
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'format',
          range: [0, 3],
        })),
      };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: indexMock,
          update: jest.fn(),
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);

      selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });

      expect(mockFormat).toHaveBeenCalled();
    });

    it('should call model.unformat when tool getFormattingOptions returns Unformat action', () => {
      const mockUnformat = jest.spyOn(model, 'unformat').mockImplementation(() => undefined);
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'unformat',
          range: [0, 3],
        })),
      };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: indexMock,
          update: jest.fn(),
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);

      selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });

      expect(mockUnformat).toHaveBeenCalled();
    });

    it('should throw when segment has no textRange', () => {
      const toolMock = { getFormattingOptions: jest.fn() };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
        }]),
      };

      jest.spyOn(model, 'getCaret').mockReturnValue({ index: indexMock } as unknown as ReturnType<typeof model.getCaret>);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow('TextRange of the index should be defined');
    });

    it('should throw when segment has no blockIndex', () => {
      const toolMock = { getFormattingOptions: jest.fn() };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret').mockReturnValue({ index: indexMock } as unknown as ReturnType<typeof model.getCaret>);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow('BlockIndex should be defined');
    });

    it('should throw when segment has no dataKey', () => {
      const toolMock = { getFormattingOptions: jest.fn() };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret').mockReturnValue({ index: indexMock } as unknown as ReturnType<typeof model.getCaret>);

      expect(() => {
        selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });
      }).toThrow('DataKey of the index should be defined');
    });

    it('should collapse selection to end when keepSelection is false', () => {
      const caretUpdateMock = jest.fn();
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'format',
          range: [0, 3],
        })),
      };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
        withTextRange: jest.fn(() => ({ getTextSegments: jest.fn(() => []) })),
      };

      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: indexMock,
          update: caretUpdateMock,
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);

      selectionManager.applyInlineTool({
        toolName: 'bold' as InlineToolName,
        keepSelection: false,
      });

      expect(caretUpdateMock).toHaveBeenCalledWith(expect.objectContaining({ getTextSegments: expect.any(Function) }));
    });

    it('should override tool action when action parameter is provided', () => {
      const mockUnformat = jest.spyOn(model, 'unformat').mockImplementation(() => undefined);
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'format',
          range: [0, 3],
        })),
      };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: indexMock,
          update: jest.fn(),
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);

      // Tool suggests Format, but we override with Unformat
      selectionManager.applyInlineTool({
        toolName: 'bold' as InlineToolName,
        action: 'unformat' as FormattingAction,
      });

      expect(mockUnformat).toHaveBeenCalled();
    });

    it('should not update caret for non-current userId', () => {
      const caretUpdateMock = jest.fn();
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'format',
          range: [0, 3],
        })),
      };
      const facadeMock = { create: jest.fn(() => toolMock) };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', facadeMock]]);

      const indexMock = {
        getTextSegments: jest.fn(() => [{
          blockIndex: 0,
          dataKey: 'text',
          textRange: [0, 3],
        }]),
      };

      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: indexMock,
          update: caretUpdateMock,
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);

      // Apply tool with a different userId
      selectionManager.applyInlineTool({
        toolName: 'bold' as InlineToolName,
        userId: 'another-user',
      });

      // Caret should not be updated for non-current user
      expect(caretUpdateMock).not.toHaveBeenCalled();
    });
  });

  describe('.selectedBlocks()', () => {
    function mockCurrentSelection(index: unknown): void {
      jest.spyOn(model, 'getCaret').mockReturnValue({ index } as unknown as ReturnType<typeof model.getCaret>);
    }

    // Built via Object.create rather than `new` so the real constructors' full
    // parameter types (TextSegment, DocumentId, ...) don't need to be satisfied here.
    function mockTextIndex(segments: Array<{ blockIndex: number }>): unknown {
      return Object.assign(Object.create(TextIndex.prototype), { segments });
    }

    function mockBlockIndex(blockIndex: number): unknown {
      return Object.assign(Object.create(BlockIndex.prototype), { blockIndex });
    }

    beforeEach(() => {
      model.serialized.blocks = [];
    });

    it('should return an empty array when there is no current selection', () => {
      mockCurrentSelection(null);

      expect(selectionManager.selectedBlocks()).toEqual([]);
    });

    it('should return an empty array when the current selection is neither a BlockIndex nor a TextIndex', () => {
      mockCurrentSelection({ segments: [{ blockIndex: 0 }] });

      expect(selectionManager.selectedBlocks()).toEqual([]);
    });

    it('should return the block for a whole-block selection', () => {
      model.serialized.blocks = [{ id: 'b0' }, { id: 'b1' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockBlockIndex(1));

      expect(selectionManager.selectedBlocks()).toEqual([{ id: 'b1' }]);
    });

    it('should return an empty array when a whole-block selection index is out of bounds', () => {
      model.serialized.blocks = [{ id: 'b0' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockBlockIndex(5));

      expect(selectionManager.selectedBlocks()).toEqual([]);
    });

    it('should return the block for a single-segment selection', () => {
      model.serialized.blocks = [{ id: 'b0' }, { id: 'b1' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockTextIndex([{ blockIndex: 1 }]));

      expect(selectionManager.selectedBlocks()).toEqual([{ id: 'b1' }]);
    });

    it('should return an empty array when the block index is out of bounds', () => {
      model.serialized.blocks = [{ id: 'b0' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockTextIndex([{ blockIndex: 5 }]));

      expect(selectionManager.selectedBlocks()).toEqual([]);
    });

    it('should return one block per segment for a composite selection', () => {
      model.serialized.blocks = [{ id: 'b0' }, { id: 'b1' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockTextIndex([{ blockIndex: 0 }, { blockIndex: 1 }]));

      expect(selectionManager.selectedBlocks()).toEqual([{ id: 'b0' }, { id: 'b1' }]);
    });

    it('should dedupe segments that point at the same block', () => {
      model.serialized.blocks = [{ id: 'b0' }, { id: 'b1' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockTextIndex([{ blockIndex: 0 }, { blockIndex: 0 }, { blockIndex: 1 }]));

      expect(selectionManager.selectedBlocks()).toEqual([{ id: 'b0' }, { id: 'b1' }]);
    });

    it('should skip segments with an out-of-bounds block index', () => {
      model.serialized.blocks = [{ id: 'b0' }] as unknown as typeof model.serialized.blocks;
      mockCurrentSelection(mockTextIndex([{ blockIndex: 7 }, { blockIndex: 0 }]));

      expect(selectionManager.selectedBlocks()).toEqual([{ id: 'b0' }]);
    });
  });

  describe('tool and listener teardown', () => {
    /**
     * Sets up a caret with one valid text segment
     * @param segment - segment returned by the caret index
     */
    const mockCaret = (segment: Record<string, unknown>): void => {
      jest.spyOn(model, 'getCaret')
        .mockReturnValue({
          index: { getTextSegments: jest.fn(() => [segment]) },
          update: jest.fn(),
        } as unknown as ReturnType<typeof model.getCaret>);
      jest.spyOn(model, 'getFragments').mockReturnValue([]);
      jest.spyOn(model, 'format').mockImplementation(() => undefined);
    };

    it('should not destroy the shared inline tool instance after applying it', () => {
      const destroy = jest.fn();
      const toolMock = {
        getFormattingOptions: jest.fn(() => ({
          action: 'format',
          range: [0, 3],
        })),
        destroy,
      };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', { create: () => toolMock }]]);
      mockCaret({
        blockIndex: 0,
        dataKey: 'text',
        textRange: [0, 3],
      });

      selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName });

      expect(destroy).not.toHaveBeenCalled();
    });

    it('should not destroy the shared inline tool instance when applying it throws', () => {
      const destroy = jest.fn();
      const toolMock = {
        getFormattingOptions: jest.fn(),
        destroy,
      };

      (toolsManager as unknown as { inlineTools: Map<unknown, unknown> }).inlineTools = new Map([['bold', { create: () => toolMock }]]);
      mockCaret({
        blockIndex: 0,
        dataKey: 'text',
      });

      expect(() => selectionManager.applyInlineTool({ toolName: 'bold' as InlineToolName })).toThrow();
      expect(destroy).not.toHaveBeenCalled();
    });

    it('should stop handling caret updates after destroy', () => {
      // @ts-expect-error - Mocked instance
      const ownModel = new EditorJSModel();
      let signal: AbortSignal | undefined;

      ownModel.addEventListener = (_type: EventType, _callback: (e: Event) => void, options?: AddEventListenerOptions) => {
        signal = options?.signal;
      };

      const manager = new SelectionManager(
        { userId: 'user' } as unknown as CoreConfigValidated,
        ownModel,
        eventBus,
        toolsManager
      );

      manager.destroy();

      expect(signal?.aborted).toBe(true);
    });
  });
});
