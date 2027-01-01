import { createDataKey } from './DataKey.js';

describe('createDataKey', () => {
  it.each(['text', 'items.0.content', 'rows.2.cells.0', ''])('should accept %j', (key) => {
    expect(createDataKey(key)).toBe(key);
  });

  it('should accept a number', () => {
    expect(createDataKey(0)).toBe(0);
  });

  it.each([
    ['items[0].content', 'items.0.content'],
    ['rows[2][0]', 'rows.2.0'],
    ['[1].text', '1.text'],
  ])('should reject %j and suggest %j', (key, suggestion) => {
    expect(() => createDataKey(key)).toThrow(`Data key "${key}" contains brackets, use dot notation instead: "${suggestion}"`);
  });

  it.each(['items[', 'items]'])('should reject an unpaired bracket in %j', (key) => {
    expect(() => createDataKey(key)).toThrow('contains brackets');
  });
});
