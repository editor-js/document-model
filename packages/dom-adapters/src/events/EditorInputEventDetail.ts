import type { DataKey, TextRange } from '@editorjs/sdk';

/**
 * Part of the selection inside one input
 */
export interface InputSelection {
  /**
   * Data key the input is registered under
   */
  key: DataKey;

  /**
   * Selection offsets in the input's text; `[n, n]` for a caret
   */
  range: TextRange;
}

/**
 * Detail of the native input events the DOM adapter forwards to block tools.
 * `key` and `range` describe the input holding the start of the selection, which is also the event's target
 */
export interface EditorInputEventDetail<E extends Event> extends InputSelection {
  /**
   * Native browser event
   */
  nativeEvent: E;

  /**
   * Every input of the block the selection touches, in document order
   */
  inputs: InputSelection[];
}
