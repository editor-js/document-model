/* @jest-environment @stryker-mutator/jest-runner/jest-env/jsdom */
/* eslint-disable @typescript-eslint/no-magic-numbers -- offsets in the test markup */
import { getAbsoluteRangeOffset } from './getAbsoluteRangeOffset.js';

describe('getAbsoluteRangeOffset', () => {
  let input: HTMLElement;
  let bold: HTMLElement;

  beforeEach(() => {
    input = document.createElement('div');
    input.innerHTML = 'ab<b>cd<i>ef</i></b>gh';
    bold = input.querySelector('b')!;
  });

  it('should add the text before a text node to the offset in it', () => {
    expect(getAbsoluteRangeOffset(input, input.firstChild!, 1)).toBe(1);
    expect(getAbsoluteRangeOffset(input, bold.querySelector('i')!.firstChild!, 1)).toBe(5);
    expect(getAbsoluteRangeOffset(input, input.lastChild!, 2)).toBe(8);
  });

  it.each([[0, 0], [1, 2], [2, 6], [3, 8]])('should count the text before child %i of the input itself as %i', (child, expected) => {
    expect(getAbsoluteRangeOffset(input, input, child)).toBe(expected);
  });

  it.each([[0, 2], [1, 4], [2, 6]])('should count the text before child %i of a nested element as %i', (child, expected) => {
    expect(getAbsoluteRangeOffset(input, bold, child)).toBe(expected);
  });

  it('should return 0 for an empty input', () => {
    input.innerHTML = '';

    expect(getAbsoluteRangeOffset(input, input, 0)).toBe(0);
  });

  it('should return the offset when the parent is the text node itself', () => {
    expect(getAbsoluteRangeOffset(input.firstChild!, input.firstChild!, 2)).toBe(2);
  });

  it('should count an element holding a line break as one character', () => {
    input.innerHTML = 'ab<div><br></div>cd';

    expect(getAbsoluteRangeOffset(input, input.lastChild!, 1)).toBe(4);
    expect(getAbsoluteRangeOffset(input, input, 2)).toBe(3);
  });

  it('should throw for a node outside the parent', () => {
    expect(() => getAbsoluteRangeOffset(input, document.body, 0)).toThrow('Range is not contained by the parent node');
  });
});
