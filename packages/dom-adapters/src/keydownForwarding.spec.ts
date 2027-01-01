/* @jest-environment @stryker-mutator/jest-runner/jest-env/jsdom */
/* eslint-disable @typescript-eslint/no-magic-numbers -- text offsets in the fixture documents */
import 'reflect-metadata';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { BlockId, EditorAPI, EditorjsPluginParams, EventBus } from '@editorjs/sdk';
import { KeydownUIEventName } from '@editorjs/sdk';
import type { EditorKeydownEvent } from './events/index.js';

/**
 * The DOM helpers package ships extensionless ESM imports that Jest can't resolve
 */
jest.unstable_mockModule('@editorjs/dom', () => ({
  isNativeInput: jest.fn(() => false),
}));

const { DOMAdapters } = await import('./index.js');

/**
 * Block of the fake document
 */
interface FakeBlock {
  /** Block id */
  id: string;
  /** Text of each text input, in the order they are rendered */
  inputs: Record<string, string>;
  /** Order the inputs are registered in, if not the rendered order */
  attachOrder?: string[];
}

/**
 * Block adapter as tools use it
 */
type InputAdapter = ReturnType<InstanceType<typeof DOMAdapters>['createBlockToolAdapter']> & {
  /** Registers an input */
  setInput(key: string, input: HTMLElement): void;
};

/**
 * Plugin under test with a blocks holder that delegates keydown the way `BlocksUI` does
 */
interface Harness {
  /** Plugin under test */
  plugin: InstanceType<typeof DOMAdapters>;
  /** Event bus the plugin listens to */
  eventBus: EventTarget;
  /** Blocks holder */
  holder: HTMLElement;
  /** Wrapper elements by block id */
  wrappers: Record<string, HTMLElement>;
  /** Input elements by block id and data key */
  inputs: Record<string, Record<string, HTMLElement>>;
  /** Registers an element as the input of a data key */
  setInput: (blockId: string, key: string, input: HTMLElement) => void;
  /** Forwarded events that reached the holder, in order */
  forwarded: EditorKeydownEvent[];
}

/**
 * Harnesses created by a test, torn down after it
 */
const created: Harness[] = [];

/**
 * Mounts blocks and creates the plugin with an adapter for each of them
 * @param blocks - blocks of the document
 */
function setup(blocks: FakeBlock[]): Harness {
  const eventBus = new EventTarget();
  const holder = document.createElement('div');
  const api = {
    selection: {
      createCaret: jest.fn(() => ({
        index: null,
        userId: 'user',
        update: jest.fn(),
      })),
      onCaretUpdate: jest.fn(() => jest.fn()),
    },
    document: {
      onUpdate: jest.fn(() => jest.fn()),
    },
    blocks: {
      getIndexById: jest.fn((id: string) => blocks.findIndex(block => block.id === id)),
      getIdByIndex: jest.fn((index: number) => blocks[index]?.id),
      getTextKeys: jest.fn(({ block }: { block: number }) => Object.keys(blocks[block].inputs)),
    },
    text: {
      get: jest.fn(({ block, key }: {
        block: string;
        key: string;
      }) => blocks.find(({ id }) => id === block)?.inputs[key]),
      getFragments: jest.fn(() => []),
    },
  } as unknown as EditorAPI;

  const plugin = new DOMAdapters({
    config: {
      holder,
      userId: 'user',
    },
    api,
    eventBus: eventBus as EventBus,
  } as unknown as EditorjsPluginParams);

  const adapters: Record<string, InputAdapter> = {};
  const harness: Harness = {
    plugin,
    eventBus,
    holder,
    wrappers: {},
    inputs: {},
    setInput: (blockId, key, input) => adapters[blockId].setInput(key, input),
    forwarded: [],
  };

  holder.addEventListener('keydown', (nativeEvent) => {
    eventBus.dispatchEvent(new CustomEvent(`ui:${KeydownUIEventName}`, { detail: { nativeEvent } }));
  });
  holder.addEventListener('editorjs:keydown', event => harness.forwarded.push(event));

  blocks.forEach(({ id, inputs, attachOrder }) => {
    const wrapper = document.createElement('div');
    const adapter = plugin.createBlockToolAdapter(id as BlockId, 'tool') as InputAdapter;
    const elements: Record<string, HTMLElement> = {};

    Object.keys(inputs).forEach((key) => {
      elements[key] = document.createElement('div');
      wrapper.append(elements[key]);
    });
    (attachOrder ?? Object.keys(inputs)).forEach(key => adapter.setInput(key, elements[key]));

    adapters[id] = adapter;
    harness.wrappers[id] = wrapper;
    harness.inputs[id] = elements;
    holder.append(wrapper);
  });

  document.body.append(holder);
  created.push(harness);

  return harness;
}

/**
 * Selects text between two positions of non-empty inputs
 * @param start - input and text offset the selection starts at
 * @param end - input and text offset the selection ends at; the start when omitted
 */
function select(start: [HTMLElement, number], end: [HTMLElement, number] = start): void {
  document.getSelection()!.setBaseAndExtent(start[0].firstChild!, start[1], end[0].firstChild!, end[1]);
}

/**
 * Presses a key
 * @param target - element the browser targets the keydown at
 * @param init - keydown properties
 * @returns the native event
 */
function press(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });

  target.dispatchEvent(event);

  return event;
}

describe('keydown forwarding', () => {
  afterEach(() => {
    document.getSelection()!.removeAllRanges();
    created.splice(0).forEach(({ plugin, holder }) => {
      plugin.destroy();
      holder.remove();
    });
  });

  describe('when the selection is in inputs of one block', () => {
    it('should dispatch on the input holding the caret, with the native event and the caret position', () => {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: {
          title: 'Title',
          body: 'Body',
        },
      }]);

      select([inputs.a.body, 2]);
      const nativeEvent = press(holder, { key: 'Enter' });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].target).toBe(inputs.a.body);
      expect(forwarded[0].detail).toEqual({
        nativeEvent,
        key: 'body',
        range: [2, 2],
        inputs: [{
          key: 'body',
          range: [2, 2],
        }],
      });
      expect(forwarded[0].detail.nativeEvent).toBe(nativeEvent);
    });

    it('should list every touched input in document order, whatever order they were registered in', () => {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: {
          first: 'First',
          second: 'Second',
          third: 'Third',
        },
        attachOrder: ['third', 'first', 'second'],
      }]);

      select([inputs.a.first, 1], [inputs.a.third, 3]);
      press(holder, { key: 'Tab' });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].target).toBe(inputs.a.first);
      expect(forwarded[0].detail).toMatchObject({
        key: 'first',
        range: [1, 5],
        inputs: [
          {
            key: 'first',
            range: [1, 5],
          },
          {
            key: 'second',
            range: [0, 6],
          },
          {
            key: 'third',
            range: [0, 3],
          },
        ],
      });
    });

    it('should use the start of the selection when it was made backwards', () => {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: {
          first: 'First',
          second: 'Second',
        },
      }]);

      select([inputs.a.second, 3], [inputs.a.first, 1]);
      press(holder, { key: 'Tab' });

      expect(forwarded[0].target).toBe(inputs.a.first);
      expect(forwarded[0].detail.range).toEqual([1, 5]);
    });

    it('should use the current selection, not the one last saved to the model', () => {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: { text: 'Text' },
      }]);

      /**
       * No `selectionchange` runs between these calls, because it is asynchronous
       */
      select([inputs.a.text, 1]);
      select([inputs.a.text, 4]);
      press(holder, { key: 'Backspace' });

      expect(forwarded[0].detail.range).toEqual([4, 4]);
    });

    it('should dispatch on the element registered last for a data key', () => {
      const { holder, wrappers, inputs, setInput, forwarded } = setup([{
        id: 'a',
        inputs: { text: 'Text' },
      }]);
      const replacement = document.createElement('div');

      inputs.a.text.remove();
      wrappers.a.append(replacement);
      setInput('a', 'text', replacement);

      select([replacement, 2]);
      press(holder, { key: 'Enter' });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].target).toBe(replacement);
      expect(forwarded[0].detail.key).toBe('text');
    });

    it('should reach a listener on the block\'s wrapper and not the wrappers of other blocks', () => {
      const { holder, inputs, wrappers } = setup([
        {
          id: 'a',
          inputs: { text: 'Alpha' },
        },
        {
          id: 'b',
          inputs: { text: 'Beta' },
        },
      ]);
      const onA = jest.fn();
      const onB = jest.fn();

      wrappers.a.addEventListener('editorjs:keydown', onA);
      wrappers.b.addEventListener('editorjs:keydown', onB);

      select([inputs.b.text, 0]);
      press(holder, { key: 'Enter' });

      expect(onA).not.toHaveBeenCalled();
      expect(onB).toHaveBeenCalledTimes(1);
    });
  });

  describe('when the selection ends at the start of the next input', () => {
    const list: FakeBlock = {
      id: 'list',
      inputs: {
        one: 'One',
        two: 'Two',
        three: 'Three',
      },
    };
    const next: FakeBlock = {
      id: 'next',
      inputs: { text: 'Next' },
    };

    it.each([
      ['one', 'two'],
      ['two', 'three'],
    ])('should list only the input "%s" when it is selected from its start', (selected, following) => {
      const { holder, inputs, forwarded } = setup([list, next]);

      select([inputs.list[selected], 0], [inputs.list[following], 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].target).toBe(inputs.list[selected]);
      expect(forwarded[0].detail.inputs).toEqual([{
        key: selected,
        range: [0, 3],
      }]);
    });

    it('should forward to the block when its last input is selected from its start', () => {
      const { holder, inputs, forwarded } = setup([list, next]);

      select([inputs.list.three, 0], [inputs.next.text, 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].target).toBe(inputs.list.three);
      expect(forwarded[0].detail.inputs).toEqual([{
        key: 'three',
        range: [0, 5],
      }]);
    });

    it('should list the next input when the selection starts in the middle of one', () => {
      const { holder, inputs, forwarded } = setup([list, next]);

      select([inputs.list.two, 1], [inputs.list.three, 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded[0].detail.inputs).toEqual([
        {
          key: 'two',
          range: [1, 3],
        },
        {
          key: 'three',
          range: [0, 0],
        },
      ]);
    });

    it('should not forward when the selection starts in the middle of the last input and ends in the next block', () => {
      const { holder, inputs, forwarded } = setup([list, next]);

      select([inputs.list.three, 1], [inputs.next.text, 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward when only the boundary between two blocks is selected', () => {
      const { holder, inputs, forwarded } = setup([list, next]);

      select([inputs.list.three, 5], [inputs.next.text, 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward when a block without inputs lies in between', () => {
      const { holder, inputs, forwarded } = setup([
        list,
        {
          id: 'delimiter',
          inputs: {},
        },
        next,
      ]);

      select([inputs.list.three, 0], [inputs.next.text, 0]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(0);
    });
  });

  it('should not forward when the selection runs past an empty next input into a block without inputs', () => {
    const { holder, inputs, wrappers, forwarded } = setup([
      {
        id: 'a',
        inputs: { text: 'Text' },
      },
      {
        id: 'empty',
        inputs: { text: '' },
      },
      {
        id: 'delimiter',
        inputs: {},
      },
    ]);

    document.getSelection()!.setBaseAndExtent(inputs.a.text.firstChild!, 0, wrappers.delimiter, 0);
    press(holder, { key: 'Backspace' });

    expect(forwarded).toHaveLength(0);
  });

  describe('when the selection is not inside inputs of one block', () => {
    it('should not forward a selection across blocks', () => {
      const { holder, inputs, forwarded } = setup([
        {
          id: 'a',
          inputs: { text: 'Alpha' },
        },
        {
          id: 'b',
          inputs: { text: 'Beta' },
        },
      ]);

      select([inputs.a.text, 1], [inputs.b.text, 2]);
      press(holder, { key: 'Enter' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward a selection ending in a block without inputs', () => {
      const { holder, inputs, wrappers, forwarded } = setup([
        {
          id: 'a',
          inputs: { text: 'Alpha' },
        },
        {
          id: 'delimiter',
          inputs: {},
        },
      ]);

      wrappers.delimiter.textContent = '***';
      select([inputs.a.text, 1], [wrappers.delimiter, 1]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward a selection starting in a block without inputs', () => {
      const { holder, inputs, wrappers, forwarded } = setup([
        {
          id: 'delimiter',
          inputs: {},
        },
        {
          id: 'a',
          inputs: { text: 'Alpha' },
        },
      ]);

      wrappers.delimiter.textContent = '***';
      select([wrappers.delimiter, 1], [inputs.a.text, 1]);
      press(holder, { key: 'Backspace' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward a selection outside registered inputs', () => {
      const { holder, wrappers, forwarded } = setup([{
        id: 'delimiter',
        inputs: {},
      }]);

      wrappers.delimiter.textContent = '***';
      select([wrappers.delimiter, 1]);
      press(holder, { key: 'Enter' });

      expect(forwarded).toHaveLength(0);
    });

    it('should not forward when nothing is selected', () => {
      const { holder, forwarded } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);

      press(holder, { key: 'Enter' });

      expect(forwarded).toHaveLength(0);
    });
  });

  describe('when focus is on an element inside a block', () => {
    it.each([
      ['a plain button', (): HTMLElement => document.createElement('button')],
      ['a native input', (): HTMLElement => document.createElement('input')],
      ['an ARIA button', (): HTMLElement => {
        const element = document.createElement('div');

        element.setAttribute('role', 'button');
        element.tabIndex = 0;

        return element;
      }],
    ])('should not forward a key pressed on %s, with the selection left in another block', (_name, create) => {
      const { inputs, wrappers, forwarded } = setup([
        {
          id: 'a',
          inputs: { text: 'Alpha' },
        },
        {
          id: 'b',
          inputs: {},
        },
      ]);
      const control = create();

      wrappers.b.append(control);
      select([inputs.a.text, 1]);
      const nativeEvent = press(control, { key: 'Enter' });

      expect(forwarded).toHaveLength(0);
      expect(nativeEvent.defaultPrevented).toBe(false);
    });
  });

  describe('which keys are forwarded', () => {
    /**
     * Presses a key with the caret in the only input
     * @param init - keydown properties
     */
    function pressInInput(init: KeyboardEventInit): EditorKeydownEvent[] {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);

      select([inputs.a.text, 1]);
      press(holder, init);

      return forwarded;
    }

    it.each(['Shift', 'Control', 'Alt', 'Meta'])('should not forward %s pressed on its own', (key) => {
      expect(pressInInput({ key })).toHaveLength(0);
    });

    it('should forward a key pressed with a modifier', () => {
      const forwarded = pressInInput({
        key: 'Tab',
        shiftKey: true,
      });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].detail.nativeEvent.shiftKey).toBe(true);
    });

    it('should forward the repeats of a held key', () => {
      const forwarded = pressInInput({
        key: 'Backspace',
        repeat: true,
      });

      expect(forwarded).toHaveLength(1);
      expect(forwarded[0].detail.nativeEvent.repeat).toBe(true);
    });

    it('should not forward keys during composition', () => {
      expect(pressInInput({
        key: 'Enter',
        isComposing: true,
      })).toHaveLength(0);
    });

    it('should not forward the key that commits a composition in WebKit', () => {
      expect(pressInInput({
        key: 'Enter',
        keyCode: 229,
      })).toHaveLength(0);
    });

    it('should not forward a key that is already claimed', () => {
      const { holder, inputs, forwarded } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);
      const claim = (event: Event): void => event.preventDefault();

      select([inputs.a.text, 1]);
      document.addEventListener('keydown', claim, { capture: true });
      press(holder, { key: 'ArrowDown' });
      document.removeEventListener('keydown', claim, { capture: true });

      expect(forwarded).toHaveLength(0);
    });
  });

  describe('claiming the key', () => {
    it('should cancel the native event when a listener cancels the forwarded one', () => {
      const { holder, inputs, wrappers } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);

      wrappers.a.addEventListener('editorjs:keydown', event => event.preventDefault());
      select([inputs.a.text, 1]);

      expect(press(holder, { key: 'Tab' }).defaultPrevented).toBe(true);
    });

    it('should leave the native event untouched when no listener cancels', () => {
      const { holder, inputs, wrappers } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);

      wrappers.a.addEventListener('editorjs:keydown', jest.fn());
      select([inputs.a.text, 1]);

      expect(press(holder, { key: 'Tab' }).defaultPrevented).toBe(false);
    });

    it('should claim the key before a listener added after the plugin was created receives it', () => {
      const { holder, inputs, wrappers, eventBus } = setup([{
        id: 'a',
        inputs: { text: 'Alpha' },
      }]);
      const seen: boolean[] = [];

      eventBus.addEventListener(`ui:${KeydownUIEventName}`, (event) => {
        seen.push((event as CustomEvent<{
          /** Native keydown */
          nativeEvent: KeyboardEvent;
        }>).detail.nativeEvent.defaultPrevented);
      });
      wrappers.a.addEventListener('editorjs:keydown', event => event.preventDefault());
      select([inputs.a.text, 1]);
      press(holder, { key: 'Tab' });

      expect(seen).toEqual([true]);
    });
  });

  it('should stop forwarding after destroy', () => {
    const { plugin, holder, inputs, forwarded } = setup([{
      id: 'a',
      inputs: { text: 'Alpha' },
    }]);

    select([inputs.a.text, 1]);
    plugin.destroy();
    press(holder, { key: 'Enter' });

    expect(forwarded).toHaveLength(0);
  });

  it('should not forward to a block whose adapter was destroyed', () => {
    const { plugin, holder, inputs, forwarded } = setup([{
      id: 'a',
      inputs: { text: 'Alpha' },
    }]);

    select([inputs.a.text, 1]);
    plugin.destroyBlockToolAdapter('a' as BlockId);
    press(holder, { key: 'Enter' });

    expect(forwarded).toHaveLength(0);
  });
});
