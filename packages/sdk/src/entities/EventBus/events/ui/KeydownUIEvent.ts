import { UIEventBase } from './UIEventBase.js';

/**
 * Name of the keydown UI event (dispatched as `ui:key-down`)
 */
export const KeydownUIEventName = 'key-down';

/**
 * Payload for delegated keydown from the blocks surface
 */
export interface KeydownUIEventPayload {
  /**
   * Original keydown event from the DOM (same phase as listener — typically bubbling)
   */
  nativeEvent: KeyboardEvent;
}

/**
 * Delegated keyboard event from the editor blocks holder.
 *
 * The native event's `defaultPrevented` flag says whether a key is claimed. The event bus delivers
 * the event to every listener either way, so each listener has to follow the rule itself:
 * - return early if `nativeEvent.defaultPrevented` is `true`: a block tool or another plugin handled the key;
 * - call `nativeEvent.preventDefault()` when it handles the key.
 *
 * The block's tool gets the key first, as an `editorjs:keydown` DOM event from `@editorjs/dom-adapters`.
 * @example
 * eventBus.addEventListener(`ui:${KeydownUIEventName}`, (event) => {
 *   const { nativeEvent } = (event as KeydownUIEvent).detail;
 *
 *   if (nativeEvent.defaultPrevented || nativeEvent.key !== 'F2') {
 *     return;
 *   }
 *
 *   nativeEvent.preventDefault();
 *   openMenu();
 * });
 */
export class KeydownUIEvent extends UIEventBase<KeydownUIEventPayload> {
  /**
   * @param payload - carries the original DOM `KeyboardEvent` as `nativeEvent` for shortcut matching
   */
  constructor(payload: KeydownUIEventPayload) {
    super(KeydownUIEventName, payload);
  }
}
