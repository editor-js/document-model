import type { EditorInputEventDetail } from './EditorInputEventDetail.js';

/**
 * Name of the DOM event that forwards a native keydown to a block tool
 */
export const EditorKeydownEventName = 'editorjs:keydown';

/**
 * Native keydown forwarded to the block tool that holds the selection.
 *
 * Dispatched on the tool's input element, so a tool can listen on an input or once on its wrapper.
 * Cancelling it cancels the native keydown: the editor's and the browser's default actions don't run,
 * and plugins see the key as claimed
 */
export class EditorKeydownEvent extends CustomEvent<EditorInputEventDetail<KeyboardEvent>> {
  /**
   * @param detail - native event and the model position of the selection
   */
  constructor(detail: EditorInputEventDetail<KeyboardEvent>) {
    super(EditorKeydownEventName, {
      bubbles: true,
      cancelable: true,
      detail,
    });
  }
}

declare global {
  /**
   * Types `addEventListener('editorjs:keydown', …)` on HTML elements
   */
  interface HTMLElementEventMap {
    /**
     * Native keydown forwarded to a block tool
     */
    [EditorKeydownEventName]: EditorKeydownEvent;
  }
}
