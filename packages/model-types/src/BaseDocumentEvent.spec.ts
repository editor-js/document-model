import { createDataKey } from './DataKey.js';
import { EventAction } from './EventAction.js';
import { EventType } from './EventType.js';
import { DataNodeAddedEvent, TextAddedEvent, ValueModifiedEvent } from './events/index.js';
import { Index } from './Index/index.js';

const index = Index.data(0, createDataKey('checked'));
const newIndex = Index.data(1, createDataKey('checked'));

describe('DataNodeAddedEvent', () => {
  it('should not be marked as an initialization event by default', () => {
    expect(new DataNodeAddedEvent(index, true, 'user').detail.isInitialization).toBe(false);
  });

  it('should be marked as an initialization event when it is passed', () => {
    expect(new DataNodeAddedEvent(index, true, 'user', true).detail.isInitialization).toBe(true);
  });
});

describe('BaseDocumentEvent.withIndex()', () => {
  it('should return an event of the same class with the new index and the same details', () => {
    const data = {
      value: true,
      previous: false,
    };
    const event = new ValueModifiedEvent(index, data, 'user');
    const result = event.withIndex(newIndex);

    expect(result).toBeInstanceOf(ValueModifiedEvent);
    expect(result).not.toBe(event);
    expect(result.type).toBe(EventType.Changed);
    expect(result.detail).toEqual({
      index: newIndex,
      action: EventAction.Modified,
      data,
      userId: 'user',
    });
    expect(event.detail.index).toBe(index);
  });

  it('should replace the user when it is passed', () => {
    const event = new TextAddedEvent(Index.text([{
      blockIndex: 0,
      dataKey: createDataKey('text'),
      textRange: [0, 0],
    }]), 'a', 'user');

    expect(event.withIndex(event.detail.index, 'other').detail.userId).toBe('other');
  });

  it.each([true, false])('should keep the initialization marker %j', (isInitialization) => {
    const result = new DataNodeAddedEvent(index, true, 'user', isInitialization).withIndex(newIndex, 'other');

    expect(result).toBeInstanceOf(DataNodeAddedEvent);
    expect(result.detail).toEqual({
      index: newIndex,
      action: EventAction.Added,
      data: true,
      userId: 'other',
      isInitialization,
    });
  });
});
