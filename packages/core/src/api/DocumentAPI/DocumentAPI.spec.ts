/* eslint-disable @typescript-eslint/naming-convention */
import { beforeEach, describe, expect, jest } from '@jest/globals';
import type { CoreConfigValidated, EventBus } from '@editorjs/sdk';

jest.unstable_mockModule('@editorjs/sdk', () => ({
  UndoCoreEvent: class UndoCoreEvent {
    public name = 'undo';
  },
  RedoCoreEvent: class RedoCoreEvent {
    public name = 'redo';
  },
  CoreEventType: { DocumentReplaced: 'document:replaced' },
  EventBus: jest.fn(),
  EventType: {
    Changed: 'update',
  },
}));

jest.unstable_mockModule('@editorjs/model', () => {
  const EditorJSModel = jest.fn(() => ({
    serialized: { blocks: [] },
  }));

  return {
    EditorJSModel,
  };
});

const { EditorJSModel } = await import('@editorjs/model');
const { DocumentAPI } = await import('./DocumentAPI.js');

describe('DocumentAPI', () => {
  // @ts-expect-error - mock object, don't need to pass any arguments
  const model = new EditorJSModel();

  const dispatchEvent = jest.fn();
  const addEventListener = jest.fn();

  const documentAPI = new DocumentAPI(
    model,
    {} as unknown as CoreConfigValidated,
    {
      dispatchEvent,
      addEventListener,
    } as unknown as EventBus
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  describe('.data', () => {
    it('should return serialized model', () => {
      const mockedSerializedModel = {
        blocks: [
          {
            name: 'a',
          },
          {
            name: 'b',
          },
          {
            name: 'c',
          },
        ],
      };

      // @ts-expect-error - need to assign read only property to mock it
      model.serialized = mockedSerializedModel;

      const data = documentAPI.data;

      expect(data).toEqual(mockedSerializedModel);
    });
  });

  describe('.undo()', () => {
    it('should dispatch an undo core event', () => {
      documentAPI.undo();

      expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'undo' }));
    });
  });

  describe('.redo()', () => {
    it('should dispatch an redo core event', () => {
      documentAPI.redo();

      expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'redo' }));
    });
  });

  describe('undo and redo requested during a model dispatch', () => {
    /**
     * Creates an API over an event bus with real listeners, and a model that is dispatching
     */
    // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
    const createDispatching = () => {
      const eventBus = new EventTarget();
      const dispatchingModel = { isDispatching: true };
      const requests: string[] = [];
      const api = new DocumentAPI(
        dispatchingModel as unknown as InstanceType<typeof EditorJSModel>,
        {} as unknown as CoreConfigValidated,
        {
          addEventListener: eventBus.addEventListener.bind(eventBus),
          dispatchEvent: (event: Record<'name', string>) => requests.push(event.name),
        } as unknown as EventBus
      );

      return {
        api,
        model: dispatchingModel,
        requests,
        replaceDocument: () => eventBus.dispatchEvent(new Event('core:document:replaced')),
      };
    };

    it('should dispatch the requests in a microtask, in the order they were made', async () => {
      const { api, requests } = createDispatching();

      api.undo();
      api.redo();
      api.undo();

      expect(requests).toEqual([]);

      await Promise.resolve();

      expect(requests).toEqual(['undo', 'redo', 'undo']);
    });

    it('should drop a request when the document is replaced before the microtask', async () => {
      const { api, requests, replaceDocument } = createDispatching();

      api.undo();
      replaceDocument();
      await Promise.resolve();

      expect(requests).toEqual([]);
    });

    it('should keep a request made after the document was replaced', async () => {
      const { api, requests, replaceDocument } = createDispatching();

      api.undo();
      replaceDocument();
      api.redo();
      await Promise.resolve();

      expect(requests).toEqual(['redo']);
    });

    it('should drop a request when the API is destroyed before the microtask', async () => {
      const { api, requests } = createDispatching();

      api.undo();
      api.destroy();
      await Promise.resolve();

      expect(requests).toEqual([]);
    });
  });

  describe('.destroy()', () => {
    it('should release the EventBus listener', () => {
      const listen = jest.fn();
      const api = new DocumentAPI(
        model,
        {} as unknown as CoreConfigValidated,
        { addEventListener: listen } as unknown as EventBus
      );

      api.destroy();

      const [, , options] = listen.mock.calls[0] as [string, () => void, AddEventListenerOptions];

      expect(options.signal?.aborted).toBe(true);
    });
  });

  describe('.onUpdate()', () => {
    /**
     * EventTarget stands in for the model, so listeners are really added and removed
     * @param target - stand-in for the model
     */
    const createAPI = (target: EventTarget): InstanceType<typeof DocumentAPI> => new DocumentAPI(
      target as unknown as InstanceType<typeof EditorJSModel>,
      {} as unknown as CoreConfigValidated,
      {
        dispatchEvent,
        addEventListener,
      } as unknown as EventBus
    );

    it('should call the callback on model update', () => {
      const target = new EventTarget();
      const callback = jest.fn();

      createAPI(target).onUpdate(callback);
      target.dispatchEvent(new Event('update'));

      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('should stop calling the callback after the returned function is called', () => {
      const target = new EventTarget();
      const callback = jest.fn();

      const unsubscribe = createAPI(target).onUpdate(callback);

      unsubscribe();
      target.dispatchEvent(new Event('update'));

      expect(callback).not.toHaveBeenCalled();
    });

    it('should subscribe through an abort signal', () => {
      const target = new EventTarget();
      const addListener = jest.spyOn(target, 'addEventListener');

      createAPI(target).onUpdate(jest.fn());

      expect(addListener).toHaveBeenCalledWith('update', expect.any(Function), { signal: expect.any(AbortSignal) });
    });
  });
});
