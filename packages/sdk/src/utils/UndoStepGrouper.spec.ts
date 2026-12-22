/* eslint-disable @typescript-eslint/no-magic-numbers */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { UndoStepGrouper, type UndoTextChange } from './UndoStepGrouper.js';

/**
 * Item pushed to the grouper in these tests: a text change, or a named change of any other kind
 */
type Item = UndoTextChange | string;

const DEBOUNCE = 500;

/**
 * Creates a text insert
 * @param text - inserted text
 * @param start - offset of the insert
 * @param overrides - fields to override, such as the input
 */
const insert = (text: string, start: number, overrides: Partial<UndoTextChange> = {}): UndoTextChange => ({
  type: 'insert',
  blockIndex: 0,
  dataKey: 'text',
  start,
  text,
  ...overrides,
});

/**
 * Creates a text removal
 * @param text - removed text
 * @param start - offset the removed text started at
 */
const removal = (text: string, start: number): UndoTextChange => insert(text, start, { type: 'removal' });

describe('UndoStepGrouper', () => {
  let steps: Item[][];
  let grouper: UndoStepGrouper<Item>;

  /**
   * Ends the current browser task
   */
  const endTask = (): void => {
    jest.advanceTimersByTime(0);
  };

  /**
   * Pushes each item in a task of its own
   * @param items - changes made one task after another
   */
  const pushTasks = (...items: Item[]): void => items.forEach((item) => {
    grouper.push(item);
    endTask();
  });

  beforeEach(() => {
    jest.useFakeTimers();

    steps = [];
    grouper = new UndoStepGrouper<Item>({
      describe: item => typeof item === 'string' ? null : item,
      onStep: items => steps.push(items),
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('buffers', () => {
    it('should start a new step with all buffered items when the buffer breaks the typing chain', () => {
      const typed = insert('a', 0);
      const removed = removal('b', 1);

      pushTasks(typed);
      grouper.push(removed);
      grouper.push('block added');
      endTask();

      expect(steps).toEqual([[typed]]);

      grouper.flush();

      expect(steps).toEqual([[typed], [removed, 'block added']]);
    });

    it('should keep consecutive multi-change buffers as separate steps', () => {
      grouper.push('a1');
      grouper.push('a2');
      endTask();
      grouper.push('b1');
      grouper.push('b2');
      endTask();
      grouper.flush();

      expect(steps).toEqual([['a1', 'a2'], ['b1', 'b2']]);
    });

    it('should add items of a typing-only buffer one by one, as if each had its own task', () => {
      const [a, b, c] = [insert('a', 0), insert('b', 1), insert('c', 2)];

      pushTasks(a);
      grouper.push(b);
      grouper.push(c);
      endTask();
      grouper.flush();

      expect(steps).toEqual([[a, b, c]]);
    });

    it('should start one new step for a typing-only buffer that does not continue the open step', () => {
      const typed = insert('a', 0);
      const [b, c] = [insert('b', 10), insert('c', 11)];

      pushTasks(typed);
      grouper.push(b);
      grouper.push(c);
      endTask();
      grouper.flush();

      expect(steps).toEqual([[typed], [b, c]]);
    });

    it('should let typing continue a multi-change step that ends with a matching insert', () => {
      const [removed, replacement, next] = [removal('old', 0), insert('n', 0), insert('e', 1)];

      grouper.push(removed);
      grouper.push(replacement);
      endTask();
      pushTasks(next);
      grouper.flush();

      expect(steps).toEqual([[removed, replacement, next]]);
    });

    it('should start a new step for typing after a buffer that ends with a non-text change', () => {
      const typed = insert('a', 0);

      grouper.push(removal('b', 1));
      grouper.push('block added');
      endTask();
      pushTasks(typed);
      grouper.flush();

      expect(steps).toEqual([[removal('b', 1), 'block added'], [typed]]);
    });
  });

  describe('typing rule', () => {
    it.each<[string, Item, Item]>([
      ['a one-character insert right after the previous insert', insert('a', 3), insert('b', 4)],
      ['a Backspace removal that ends where the previous one started', removal('b', 4), removal('a', 3)],
      ['a Delete removal at the same offset', removal('a', 3), removal('b', 3)],
      ['an emoji of two UTF-16 units after a character', insert('a', 2), insert('😀', 3)],
      ['a character two UTF-16 units after an emoji', insert('😀', 3), insert('a', 5)],
      ['a Backspace of an emoji before the previous removal', removal('a', 5), removal('😀', 3)],
    ])('should continue a step with %s', (_label, first, second) => {
      pushTasks(first, second);
      grouper.flush();

      expect(steps).toEqual([[first, second]]);
    });

    it.each<[string, Item, Item]>([
      ['an insert with a gap', insert('a', 3), insert('b', 5)],
      ['an insert before the previous one', insert('a', 3), insert('b', 3)],
      ['an insert inside the previous emoji', insert('😀', 3), insert('a', 4)],
      ['a removal elsewhere', removal('a', 3), removal('b', 7)],
      ['a removal after an insert', insert('a', 3), removal('a', 3)],
      ['an insert after a removal', removal('a', 3), insert('b', 3)],
      ['a change in another block', insert('a', 3), insert('b', 4, { blockIndex: 1 })],
      ['a change in another input', insert('a', 3), insert('b', 4, { dataKey: 'caption' })],
      ['text longer than one character', insert('a', 3), insert('pasted', 4)],
      ['a character after longer text', insert('pasted', 3), insert('a', 9)],
      ['an emoji of several code points', insert('a', 3), insert('👨‍👩‍👧', 4)],
      ['a longer removal', removal('a', 3), removal('bc', 1)],
      ['a removal after a longer one', removal('bc', 3), removal('a', 2)],
      ['a non-text change', insert('a', 3), 'formatted'],
      ['a text change after a non-text one', 'formatted', insert('a', 3)],
      ['two non-text changes', 'formatted', 'unformatted'],
    ])('should not continue a step with %s', (_label, first, second) => {
      pushTasks(first, second);
      grouper.flush();

      expect(steps).toEqual([[first], [second]]);
    });
  });

  describe('timers', () => {
    it('should close the open step 500 ms after the last buffer that added to it', () => {
      const [a, b] = [insert('a', 0), insert('b', 1)];

      pushTasks(a);
      jest.advanceTimersByTime(DEBOUNCE - 100);
      pushTasks(b);
      jest.advanceTimersByTime(DEBOUNCE - 1);

      expect(steps).toEqual([]);

      jest.advanceTimersByTime(1);

      expect(steps).toEqual([[a, b]]);
    });

    it('should pause the debounce while items are buffered', () => {
      pushTasks(insert('a', 0));

      expect(jest.getTimerCount()).toBe(1);

      grouper.push(insert('b', 1));

      /**
       * Only the task-end timer is left: the debounce of the open step was cancelled
       */
      expect(jest.getTimerCount()).toBe(1);

      jest.advanceTimersByTime(0);
      grouper.flush();

      expect(steps).toEqual([[insert('a', 0), insert('b', 1)]]);
    });

    it('should include changes made in microtasks of the same task', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });

      grouper.push('first');
      queueMicrotask(() => grouper.push('from a microtask'));
      await Promise.resolve();
      endTask();
      grouper.flush();

      expect(steps).toEqual([['first', 'from a microtask']]);
    });
  });

  describe('.flush()', () => {
    it('should record the buffer, then close the open step', () => {
      const [a, b] = [insert('a', 0), insert('b', 1)];

      pushTasks(a);
      grouper.push(b);
      grouper.flush();

      expect(steps).toEqual([[a, b]]);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('should do nothing when there is nothing to record', () => {
      grouper.flush();

      expect(steps).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe.each(['reset', 'destroy'] as const)('.%s()', (method) => {
    it('should drop the buffer and the open step and cancel both timers', () => {
      pushTasks(insert('a', 0));
      grouper.push(insert('b', 1));
      grouper[method]();

      expect(jest.getTimerCount()).toBe(0);

      grouper.flush();

      expect(steps).toEqual([]);
    });

    it('should cancel the debounce of an open step', () => {
      pushTasks(insert('a', 0));
      grouper[method]();

      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
