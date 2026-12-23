/* @jest-environment @stryker-mutator/jest-runner/jest-env/jsdom */
import { describe, expect, it } from '@jest/globals';
import { createDataKey } from '@editorjs/sdk';
import { EditorKeydownEvent, EditorKeydownEventName } from './index.js';

describe('EditorKeydownEvent', () => {
  it('should give a listener added by event name a typed detail without casts', () => {
    const element = document.createElement('div');
    const nativeEvent = new KeyboardEvent('keydown', { key: 'Enter' });
    let pressed: string | undefined;

    /**
     * Fails to compile if the event name is missing from `HTMLElementEventMap`
     */
    element.addEventListener('editorjs:keydown', (event) => {
      pressed = event.detail.nativeEvent.key;
    });

    element.dispatchEvent(new EditorKeydownEvent({
      nativeEvent,
      key: createDataKey('text'),
      range: [0, 0],
      inputs: [],
    }));

    expect(pressed).toBe('Enter');
  });

  it('should bubble and be cancelable', () => {
    const event = new EditorKeydownEvent({
      nativeEvent: new KeyboardEvent('keydown'),
      key: createDataKey('text'),
      range: [0, 0],
      inputs: [],
    });

    expect(event.type).toBe(EditorKeydownEventName);
    expect(event.bubbles).toBe(true);
    expect(event.cancelable).toBe(true);
  });
});
