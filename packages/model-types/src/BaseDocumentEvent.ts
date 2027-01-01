import type { EventAction } from './EventAction.js';
import { EventType } from './EventType.js';
import type { IndexBase } from './Index/IndexBase.js';
import type { PartialIndex } from './Index/PartialIndex.js';
import type { ModifiedEventData } from './EventBus.js';

export type { ModifiedEventData };

/**
 * Common fields for all events related to the document model
 */
export interface EventPayloadBase<Action extends EventAction, Data = unknown, I extends IndexBase = IndexBase> {
  /**
   * The index of changed information
   */
  index: I;

  /**
   * The action that was performed on the information
   */
  action: Action;

  /**
   * The data of the changed information
   */
  data: Data;

  /**
   * User identifier
   */
  userId: number | string;
}

/**
 * BaseDocumentEvent Custom Event
 */
export class BaseDocumentEvent<Action extends EventAction, Data = unknown, I extends IndexBase = IndexBase> extends CustomEvent<EventPayloadBase<Action, Data, I>> {
  /**
   * BaseDocumentEvent class constructor
   * @param index - index of the modified value in the document
   * @param action - the action that was performed
   * @param data - payload describing the change
   * @param userId - user identifier
   */
  constructor(index: I | PartialIndex, action: Action, data: Data, userId: string | number) {
    super(EventType.Changed, {
      detail: {
        index: index as I,
        action,
        data,
        userId,
      },
    });
  }

  /**
   * Returns an event of the same class with another index and the same action and data.
   * Used to re-dispatch an event of a child with the index known to its parent.
   *
   * Classes with their own detail fields or constructor parameters override this method to keep them
   * @param index - index of the new event
   * @param userId - user identifier, the event's own one by default
   */
  public withIndex(index: IndexBase, userId: string | number = this.detail.userId): this {
    const EventClass = this.constructor as new (index: IndexBase, data: Data, userId: string | number) => this;

    return new EventClass(index, this.detail.data, userId);
  }
}
