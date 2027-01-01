/* eslint-disable jsdoc/require-jsdoc, @typescript-eslint/naming-convention */
import { jest } from '@jest/globals';
import type { EditorjsPluginParams, EventBus } from '@editorjs/sdk';

class FakeElement extends EventTarget {
  public children: FakeElement[] = [];

  public classList = { add: jest.fn() };

  public appendChild = jest.fn((child: FakeElement) => {
    this.children.push(child);

    return child;
  });

  public remove = jest.fn();

  public setAttribute = jest.fn();

  public removeAttribute = jest.fn();
}

class FakeUIEvent {
  constructor(public readonly detail: unknown) {}
}

class BeforeInputUIEvent extends FakeUIEvent {}

class KeydownUIEvent extends FakeUIEvent {}

class CopyUIEvent extends FakeUIEvent {}

jest.unstable_mockModule('@editorjs/sdk', () => ({
  CoreEventType: {
    BlockAdded: 'block-added',
    BlockRemoved: 'block-removed',
  },
  UiComponentType: { Blocks: 'Blocks' },
  BeforeInputUIEvent,
  KeydownUIEvent,
  CopyUIEvent,
}));

jest.unstable_mockModule('@editorjs/dom', () => ({
  make: jest.fn(() => new FakeElement()),
  isNativeInput: jest.fn(() => false),
}));

const dropRange = {};
const getCaretRangeFromPoint = jest.fn<() => unknown>(() => dropRange);

jest.unstable_mockModule('./getCaretRangeFromPoint.js', () => ({ getCaretRangeFromPoint }));

jest.unstable_mockModule('./Blocks.module.pcss', () => ({ default: {} }));

jest.unstable_mockModule('./Blocks.const.js', () => ({
  blocksCss: { blocks: 'blocks' },
  blockCss: {
    block: 'block',
    contents: 'contents',
  },
}));

jest.unstable_mockModule('./events/index.js', () => ({
  BlocksHolderRenderedUIEvent: class extends FakeUIEvent {},
  BlockSelectedUIEvent: class extends FakeUIEvent {},
}));

(globalThis as unknown as { document: unknown }).document = {
  createElement: () => new FakeElement(),
  createTextNode: () => ({}),
};

const { BlocksUI } = await import('./Blocks.js');

function createParams(): {
  params: EditorjsPluginParams;
  dispatchEvent: jest.Mock;
} {
  const dispatchEvent = jest.fn();
  const eventBus = {
    addEventListener: jest.fn(),
    dispatchEvent,
  } as unknown as EventBus;

  return {
    params: {
      eventBus,
      api: {},
    } as unknown as EditorjsPluginParams,
    dispatchEvent,
  };
}

function getBlocksHolder(dispatchEvent: jest.Mock): FakeElement {
  const [renderedEvent] = dispatchEvent.mock.calls[0] as [ { detail: { blocksHolder: FakeElement } } ];

  return renderedEvent.detail.blocksHolder;
}

function dispatchedOfType(dispatchEvent: jest.Mock, type: new (...args: never[]) => unknown): unknown[] {
  return dispatchEvent.mock.calls.filter(([event]) => event instanceof type);
}

describe('BlocksUI', () => {
  describe('dropping text', () => {
    const input = (inputType: string): Event => Object.assign(new Event('beforeinput', { cancelable: true }), {
      data: null,
      inputType,
      isComposing: false,
      dataTransfer: null,
      getTargetRanges: () => [],
    });
    const drop = (text = 'text'): Event => Object.assign(new Event('drop'), {
      clientX: 1,
      clientY: 2,
      dataTransfer: { getData: () => text },
    });
    const run = (...events: Event[]): unknown[] => {
      const { params, dispatchEvent } = createParams();

      new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);

      events.forEach(event => holder.dispatchEvent(event));

      return dispatchedOfType(dispatchEvent, BeforeInputUIEvent)
        .map(call => (call as [{
          detail: {
            inputType: string;
            drop?: unknown;
          };
        }])[0].detail)
        .map(detail => [detail.inputType, detail.drop]);
    };
    const target = {
      range: dropRange,
      data: 'text',
    };

    it('should pass the drop on with deleteByDrag and skip the insertFromDrop after it', () => {
      expect(run(drop(), input('deleteByDrag'), input('insertFromDrop'))).toEqual([['deleteByDrag', target]]);
      expect(getCaretRangeFromPoint).toHaveBeenCalledWith(1, 2);
    });

    it('should delegate insertFromDrop when nothing was removed first', () => {
      expect(run(drop(), input('insertFromDrop'))).toEqual([['insertFromDrop', undefined]]);
    });

    it('should delegate the insertFromDrop of a later drop', () => {
      expect(run(drop(), input('deleteByDrag'), drop(), input('insertFromDrop')))
        .toEqual([['deleteByDrag', target], ['insertFromDrop', undefined]]);
    });

    it('should not use the drop of an earlier drag', () => {
      expect(run(drop(), new Event('dragstart'), input('deleteByDrag'))).toEqual([['deleteByDrag', undefined]]);
    });

    it.each([
      ['has no text', ''],
      ['has no position', 'text'],
    ])('should delegate both events unchanged when the drop %s', (_, text) => {
      if (text !== '') {
        getCaretRangeFromPoint.mockReturnValueOnce(null);
      }

      expect(run(drop(text), input('deleteByDrag'), input('insertFromDrop')))
        .toEqual([['deleteByDrag', undefined], ['insertFromDrop', undefined]]);
    });
  });

  describe('undo and redo keys', () => {
    /**
     * Presses Cmd+Z in the blocks holder
     * @param options - modifier state, and whether a listener of the delegated event claims the key
     * @param options.shiftKey - whether Shift is held
     * @param options.isClaimed - whether the key is claimed
     */
    function pressUndo({ shiftKey, isClaimed }: {
      shiftKey: boolean;
      isClaimed: boolean;
    }): {
        undo: jest.Mock;
        redo: jest.Mock;
      } {
      const { params, dispatchEvent } = createParams();
      const undo = jest.fn();
      const redo = jest.fn();

      Object.assign(params.api, {
        document: {
          undo,
          redo,
        },
      });
      new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);

      dispatchEvent.mockImplementation((event) => {
        if (isClaimed && event instanceof KeydownUIEvent) {
          (event.detail as { nativeEvent: Event }).nativeEvent.preventDefault();
        }
      });
      holder.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
        code: 'KeyZ',
        metaKey: true,
        ctrlKey: false,
        shiftKey,
      }));

      return {
        undo,
        redo,
      };
    }

    it.each([
      ['undo', false],
      ['redo', true],
    ] as const)('should %s unless the key is claimed', (action, shiftKey) => {
      expect(pressUndo({
        shiftKey,
        isClaimed: false,
      })[action]).toHaveBeenCalledTimes(1);

      const claimed = pressUndo({
        shiftKey,
        isClaimed: true,
      });

      expect(claimed.undo).not.toHaveBeenCalled();
      expect(claimed.redo).not.toHaveBeenCalled();
    });
  });

  describe('.destroy()', () => {
    it('should stop delegating keydown events from the blocks holder', () => {
      const { params, dispatchEvent } = createParams();
      const blocksUI = new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);

      holder.dispatchEvent(new Event('keydown'));

      expect(dispatchedOfType(dispatchEvent, KeydownUIEvent)).toHaveLength(1);

      blocksUI.destroy();
      holder.dispatchEvent(new Event('keydown'));

      expect(dispatchedOfType(dispatchEvent, KeydownUIEvent)).toHaveLength(1);
    });

    it('should stop delegating beforeinput events from the blocks holder', () => {
      const { params, dispatchEvent } = createParams();
      const blocksUI = new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);
      const beforeInput = (): Event => Object.assign(new Event('beforeinput', { cancelable: true }), {
        data: 'a',
        inputType: 'insertText',
        isComposing: false,
        dataTransfer: null,
        getTargetRanges: () => [],
      });

      holder.dispatchEvent(beforeInput());

      expect(dispatchedOfType(dispatchEvent, BeforeInputUIEvent)).toHaveLength(1);

      blocksUI.destroy();
      holder.dispatchEvent(beforeInput());

      expect(dispatchedOfType(dispatchEvent, BeforeInputUIEvent)).toHaveLength(1);
    });

    it('should stop delegating copy events from the blocks holder', () => {
      const { params, dispatchEvent } = createParams();
      const blocksUI = new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);

      holder.dispatchEvent(new Event('copy'));

      expect(dispatchedOfType(dispatchEvent, CopyUIEvent)).toHaveLength(1);

      blocksUI.destroy();
      holder.dispatchEvent(new Event('copy'));

      expect(dispatchedOfType(dispatchEvent, CopyUIEvent)).toHaveLength(1);
    });

    it('should detach the blocks holder', () => {
      const { params, dispatchEvent } = createParams();
      const blocksUI = new BlocksUI(params);
      const holder = getBlocksHolder(dispatchEvent);

      blocksUI.destroy();

      expect(holder.remove).toHaveBeenCalled();
    });
  });
});
