import type { DataKey } from '@editorjs/model-types';

/**
 * Time in milliseconds without new changes after which the open step is closed
 */
const DEBOUNCE_TIMEOUT = 500;

/**
 * Text change, described for the typing rule
 */
export interface UndoTextChange {
  /**
   * Whether the text was inserted or removed
   */
  type: 'insert' | 'removal';

  /**
   * Index of the changed block
   */
  blockIndex: number;

  /**
   * Data key of the changed input
   */
  dataKey: DataKey | string;

  /**
   * Offset the inserted or removed text starts at, in UTF-16 units
   */
  start: number;

  /**
   * Inserted or removed text
   */
  text: string;
}

/**
 * What an undo manager provides to the grouper
 */
export interface UndoStepGrouperOptions<T> {
  /**
   * Describes an item for the typing rule. Returns null for anything that isn't a text insert or removal
   * @param item - item pushed to the grouper
   */
  describe: (item: T) => UndoTextChange | null;

  /**
   * Receives the items of a closed step, in the order they were pushed
   * @param items - items of the step
   */
  onStep: (items: T[]) => void;
}

/**
 * Checks if the text is one character: one Unicode code point, so an emoji such as 😀 counts as one
 * @param text - text to check
 */
function isOneCharacter(text: string): boolean {
  const [first] = text;

  return first !== undefined && first.length === text.length;
}

/**
 * Typing rule: checks if a change continues the one before it
 * @param previous - description of the earlier change
 * @param next - description of the later change
 */
function continuesTyping(previous: UndoTextChange | null, next: UndoTextChange | null): boolean {
  if (previous === null || next === null) {
    return false;
  }

  if (previous.type !== next.type || previous.blockIndex !== next.blockIndex || previous.dataKey !== next.dataKey) {
    return false;
  }

  if (!isOneCharacter(previous.text) || !isOneCharacter(next.text)) {
    return false;
  }

  if (next.type === 'insert') {
    return next.start === previous.start + previous.text.length;
  }

  /**
   * Backspace removes the character before the previous one, Delete keeps removing at the same offset
   */
  return next.start + next.text.length === previous.start || next.start === previous.start;
}

/**
 * Decides where undo steps are cut, so every undo manager groups changes the same way.
 *
 * Items pushed in one browser task are buffered until the task ends. A buffer that only continues typing is
 * recorded item by item; any other buffer (Enter, paste, conversion) becomes a step of its own.
 * @template T - what the manager records: a model event, an operation
 */
export class UndoStepGrouper<T> {
  /**
   * Describes items for the typing rule
   */
  readonly #describe: UndoStepGrouperOptions<T>['describe'];

  /**
   * Receives closed steps
   */
  readonly #onStep: UndoStepGrouperOptions<T>['onStep'];

  /**
   * Items pushed since the last task-end timer
   */
  #buffer: T[] = [];

  /**
   * Step that following typing may still continue
   */
  #openStep: T[] | null = null;

  /**
   * Fires when the current task is over
   */
  #taskTimer?: ReturnType<typeof setTimeout>;

  /**
   * Closes the open step after a pause. Never pending while the buffer holds items
   */
  #debounceTimer?: ReturnType<typeof setTimeout>;

  /**
   * @param options - how to describe items, and where to hand closed steps
   */
  constructor({ describe, onStep }: UndoStepGrouperOptions<T>) {
    this.#describe = describe;
    this.#onStep = onStep;
  }

  /**
   * Adds an item to the current task's buffer
   * @param item - item to record
   */
  public push(item: T): void {
    this.#buffer.push(item);

    if (this.#buffer.length > 1) {
      return;
    }

    /**
     * An overdue debounce could otherwise fire before the task-end timer and split typing
     */
    clearTimeout(this.#debounceTimer);

    /**
     * A task is one run of the event loop: an input handler, everything it does synchronously, and the microtasks it
     * queues. A 0 ms timer runs in a later task, so by then all of that is done.
     *
     * - `queueMicrotask` would run too early, before microtasks queued later in the same task, such as the events
     * a new block dispatches for its inputs.
     * - `requestAnimationFrame` would run too late, merging the input tasks of a whole frame, and not at all in a
     * background tab.
     */
    this.#taskTimer = setTimeout(() => this.#recordBuffer(), 0);
  }

  /**
   * Records the buffer and closes the open step at once
   */
  public flush(): void {
    this.#recordBuffer();
    this.#closeStep();
  }

  /**
   * Drops the buffer and the open step without recording them
   */
  public reset(): void {
    clearTimeout(this.#taskTimer);
    clearTimeout(this.#debounceTimer);

    this.#buffer = [];
    this.#openStep = null;
  }

  /**
   * Cancels both timers and drops everything that isn't recorded yet
   */
  public destroy(): void {
    this.reset();
  }

  /**
   * Moves the buffer into the open step, or into a new one.
   *
   * Runs when the task that filled the buffer has ended (see {@link push}). The browser may run the next input task
   * before the timer if it is already queued, so a buffer can hold two tasks: keystrokes are still recorded as typing,
   * while a keystroke followed by Enter becomes one step.
   */
  #recordBuffer(): void {
    clearTimeout(this.#taskTimer);

    const items = this.#buffer;

    if (items.length === 0) {
      return;
    }

    this.#buffer = [];

    const isTyping = items.every((item, i) => i === 0 || this.#continues(items[i - 1], item));

    if (isTyping) {
      items.forEach(item => this.#addToStep(item));
    } else {
      this.#closeStep();
      this.#openStep = items;
    }

    this.#debounceTimer = setTimeout(() => this.#closeStep(), DEBOUNCE_TIMEOUT);
  }

  /**
   * Adds an item to the open step if it continues the step's last item, otherwise starts a new step
   * @param item - item to add
   */
  #addToStep(item: T): void {
    if (this.#openStep !== null && this.#continues(this.#openStep[this.#openStep.length - 1], item)) {
      this.#openStep.push(item);

      return;
    }

    this.#closeStep();
    this.#openStep = [item];
  }

  /**
   * Hands the open step to the manager
   */
  #closeStep(): void {
    clearTimeout(this.#debounceTimer);

    const step = this.#openStep;

    this.#openStep = null;

    if (step !== null) {
      this.#onStep(step);
    }
  }

  /**
   * Checks if an item continues the one before it by the typing rule
   * @param previous - earlier item
   * @param next - later item
   */
  #continues(previous: T, next: T): boolean {
    return continuesTyping(this.#describe(previous), this.#describe(next));
  }
}
