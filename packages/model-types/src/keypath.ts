import { BlockChildType, NODE_TYPE_HIDDEN_PROP } from './BlockChildType.js';

/**
 * Returns an own member of an object or an array. Inherited ones aren't data: a key like `__proto__` would lead to the prototype shared by
 * all objects, and `constructor` or a getter of a node would look like existing data
 * @param data - object to get the member of
 * @param key - name of the member
 */
function getOwn(data: unknown, key: string): unknown {
  if (data === undefined || data === null || !Object.prototype.hasOwnProperty.call(data, key)) {
    return undefined;
  }

  return (data as Record<string, unknown>)[key];
}

/**
 * Sets an own member of an object or an array
 * @param data - object to set the member of
 * @param key - name of the member
 * @param value - what the member will hold
 */
function setOwn(data: Record<string, unknown>, key: string, value: unknown): void {
  /**
   * Assigning `__proto__` changes the prototype of the object instead of adding a member
   */
  if (key === '__proto__') {
    Object.defineProperty(data, key, {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    });

    return;
  }

  data[key] = value;
}

/**
 * Checks if the last segment of the keypath is a position in an array.
 * Object members can't be told from array elements by the key, so members with digit-only names aren't supported
 * @param key - keypath to check
 */
function isArrayPosition(key: string | number): boolean {
  return /(^|\.)\d+$/.test(String(key));
}

/**
 * Get value from object by keypath
 * @param data - object to get value from
 * @param keys - keypath to a value
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for recursive keypath traversal
function get<T = unknown>(data: Record<string | number | symbol, any>, keys: string | string[]): T | undefined {
  const parsedKeys = Array.isArray(keys) ? keys : keys.split('.');
  const key = parsedKeys.shift();

  if (key === undefined) {
    return data as T;
  }

  const member = getOwn(data, key);

  if (member === undefined) {
    return undefined;
  }

  return get(member as Record<string, unknown>, parsedKeys);
}

/**
 * Set value to object by keypath
 * @param data - object to set value to
 * @param keys - keypath to a value
 * @param value - new value to assign at the keypath
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for recursive keypath traversal
function set<T = unknown>(data: Record<string | number | symbol, any>, keys: string | string[], value: T): void {
  const parsedKeys = Array.isArray(keys) ? keys : keys.split('.');
  const key = parsedKeys.shift();

  if (key === undefined) {
    return;
  }

  if (parsedKeys.length === 0) {
    setOwn(data, key, value);

    return;
  }

  if (getOwn(data, key) === undefined) {
    setOwn(data, key, isArrayPosition(parsedKeys[0]) ? [] : {});
  }

  set(getOwn(data, key) as Record<string, unknown>, parsedKeys, value);
}

/**
 * Check if object has value by keypath
 * @param data - object to check
 * @param keys - keypath to a value
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for recursive keypath traversal
function has(data: Record<string | number | symbol, any>, keys: string | string[]): boolean {
  return get(data, keys) !== undefined;
}

/**
 * Insert a value into an array at the index specified by the last key segment.
 * Does nothing if the path does not exist or the parent is not an array.
 * @param data - root object
 * @param keys - keypath where the last segment is the target index
 * @param value - value to splice in
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for recursive keypath traversal
function insert<T = unknown>(data: Record<string | number | symbol, any>, keys: string | string[], value: T): void {
  const parsedKeys = Array.isArray(keys) ? [...keys] : keys.split('.');

  if (parsedKeys.length === 0) {
    return;
  }

  const lastKey = parsedKeys.pop()!;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for generic array access
  const parent = get<any[]>(data, parsedKeys);

  if (!Array.isArray(parent)) {
    return;
  }

  if (!isArrayPosition(lastKey)) {
    return;
  }

  parent.splice(Number(lastKey), 0, value);
}

/**
 * Remove value from object by keypath.
 * For array parents the element is spliced out (removes the slot entirely).
 * For object parents the property is deleted.
 * Does nothing if the path does not exist.
 * @param data - object to remove value from
 * @param keys - keypath to the value to remove
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for recursive keypath traversal
function remove(data: Record<string | number | symbol, any>, keys: string | string[]): void {
  const parsedKeys = Array.isArray(keys) ? [...keys] : keys.split('.');

  if (parsedKeys.length === 0) {
    return;
  }

  const lastKey = parsedKeys.pop()!;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- needed for generic object access
  const parent = get<Record<string | number, any>>(data, parsedKeys);

  if (parent === undefined || parent === null) {
    return;
  }

  if (Array.isArray(parent)) {
    if (!isArrayPosition(lastKey)) {
      return;
    }

    parent.splice(Number(lastKey), 1);
  } else {
    delete parent[lastKey];
  }
}

/**
 * Renumbers array-indexed segments in a set of dot-notation keys so that
 * each prefix's first array index becomes 0.
 *
 * For example, given keys `['items.2.text', 'items.3.text']` the result is
 * `{ 'items.2.text': 'items.0.text', 'items.3.text': 'items.1.text' }`.
 *
 * Keys that contain no numeric segment are returned unchanged.
 * @param keys - flat dot-notation data keys to renumber
 * @returns a map of original key → renumbered key
 */
function renumberKeys(keys: string[]): Map<string, string> {
  const minArrayIndices = new Map<string, number>();

  for (const key of keys) {
    const segments = key.split('.');
    const numericIdx = segments.findIndex(isArrayPosition);

    if (numericIdx !== -1) {
      const prefix = segments.slice(0, numericIdx).join('.');
      const index = Number(segments[numericIdx]);
      const current = minArrayIndices.get(prefix);

      if (current === undefined || index < current) {
        minArrayIndices.set(prefix, index);
      }
    }
  }

  const result = new Map<string, string>();

  for (const key of keys) {
    const segments = key.split('.');
    const numericIdx = segments.findIndex(isArrayPosition);

    if (numericIdx !== -1) {
      const prefix = segments.slice(0, numericIdx).join('.');
      const minIndex = minArrayIndices.get(prefix);

      if (minIndex !== undefined) {
        const renumbered = [...segments];

        renumbered[numericIdx] = String(Number(segments[numericIdx]) - minIndex);
        result.set(key, renumbered.join('.'));

        continue;
      }
    }

    result.set(key, key);
  }

  return result;
}

/**
 * Checks if serialized data holds something addressed by a position: elements of an array, or characters of a text.
 * An array inside of a value node is a single value, so it doesn't count
 * @param data - serialized data to check
 */
function hasPositions(data: unknown): boolean {
  if (typeof data !== 'object' || data === null) {
    return false;
  }

  if (NODE_TYPE_HIDDEN_PROP in data) {
    return data[NODE_TYPE_HIDDEN_PROP] === BlockChildType.Text && (data as Record<string, unknown>).value !== '';
  }

  return Array.isArray(data) ? data.length > 0 : Object.values(data).some(hasPositions);
}

/**
 * Checks if a key is the passed key, or is inside of it
 * @param key - keypath to check
 * @param parent - keypath which can hold it
 */
function isAtOrInside(key: string | number, parent: string): boolean {
  return key === parent || String(key).startsWith(`${parent}.`);
}

export { get, set, has, insert, remove, renumberKeys, isArrayPosition, isAtOrInside, hasPositions };
