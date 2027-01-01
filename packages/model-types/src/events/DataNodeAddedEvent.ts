import type { BlockNodeDataSerializedValue } from '../BlockNode.js';
import type { DataIndex } from '../Index/DataIndex.js';
import type { PartialIndex } from '../Index/PartialIndex.js';
import { EventAction } from '../EventAction.js';
import { BaseDocumentEvent, type EventPayloadBase } from '../BaseDocumentEvent.js';

/**
 * Details of the DataNodeAdded event
 */
export interface DataNodeAddedEventDetail extends EventPayloadBase<EventAction.Added, BlockNodeDataSerializedValue, DataIndex> {
  /**
   * True if the node comes from the data of a new block, or holds a default a tool registers, so every client adds it on its own.
   * Such events aren't sent to other users or recorded for undo
   */
  isInitialization: boolean;
}

/**
 * DataNodeAdded Custom Event
 */
export class DataNodeAddedEvent extends BaseDocumentEvent<EventAction.Added, BlockNodeDataSerializedValue, DataIndex> {
  /**
   * Event details
   */
  declare public readonly detail: DataNodeAddedEventDetail;

  /**
   * DataNodeAdded class constructor
   * @param index - index of the added BlockNode in the document
   * @param data - data serialized value
   * @param userId - user identifier
   * @param isInitialization - true if every client adds the node on its own
   */
  constructor(index: DataIndex | PartialIndex, data: BlockNodeDataSerializedValue, userId: string | number, isInitialization = false) {
    super(index, EventAction.Added, data, userId);

    this.detail.isInitialization = isInitialization;
  }

  /**
   * Returns the same event with another index. Keeps the initialization marker
   * @param index - index of the new event
   * @param userId - user identifier, the event's own one by default
   */
  public override withIndex(index: DataIndex | PartialIndex, userId: string | number = this.detail.userId): this {
    return new DataNodeAddedEvent(index, this.detail.data, userId, this.detail.isInitialization) as this;
  }
}
