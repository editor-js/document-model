import { createDataKey, Index } from '@editorjs/sdk';
import { Operation, OperationType } from './Operation.js';
import { toModelData } from './toModelData.js';

describe('toModelData', () => {
  const dataIndex = Index.data(0, createDataKey('items.0'));

  it.each([OperationType.Insert, OperationType.Delete])('should unwrap the data node of %s', (type) => {
    const node = { depth: 0 };

    expect(toModelData(new Operation(type, dataIndex, { payload: [node] }, 'user'))).toBe(node);
  });

  it('should return undefined for an empty payload of a data node', () => {
    expect(toModelData(new Operation(OperationType.Insert, dataIndex, { payload: [] }, 'user'))).toBeUndefined();
  });

  it('should return blocks as they are', () => {
    const payload = [{ name: 'paragraph' }];

    expect(toModelData(new Operation(OperationType.Insert, Index.block(0), { payload }, 'user'))).toBe(payload);
  });

  it('should return text as it is', () => {
    const index = Index.text([{
      blockIndex: 0,
      dataKey: createDataKey('text'),
      textRange: [0, 0],
    }]);

    expect(toModelData(new Operation(OperationType.Insert, index, { payload: 'text' }, 'user'))).toBe('text');
  });
});
