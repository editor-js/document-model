import { CoreEventBase } from './CoreEventBase.js';
import { CoreEventType } from './CoreEventType.js';

/**
 * Event is fired after `api.blocks.render()` replaced the model's blocks or `api.blocks.clear()` removed them.
 * Anything that refers to the previous document, such as undo history, is stale from this point
 */
export class DocumentReplacedCoreEvent extends CoreEventBase<undefined> {
  /**
   * DocumentReplacedCoreEvent constructor function
   */
  constructor() {
    super(CoreEventType.DocumentReplaced, undefined);
  }
}
