import type { EditorDocumentSerialized } from '@editorjs/sdk';
import type { HandshakePayload } from '../../src/client/Message.js';
import { MessageType } from '../../src/client/MessageType.js';

type WsListener = (event: { data: string }) => void;

/**
 * Minimal WebSocket double so the test can act as OT server (handshake + remote ops).
 */
export class MockWebSocket {
  public static lastInstance: MockWebSocket | null = null;

  /**
   * Revision the server replies to a handshake with
   */
  public static handshakeRev = 0;

  /**
   * Whether the handshake reply brings the document. It doesn't for the first client of a document
   */
  public static hasDocument = true;

  public readonly url: string;

  public readyState: number = 0;

  private readonly listeners = new Map<string, Set<WsListener>>();

  /**
   * @param url - ws connection url that would be mocked
   */
  constructor(url: string | URL) {
    this.url = typeof url === 'string' ? url : url.toString();
    MockWebSocket.lastInstance = this;
    // eslint-disable-next-line no-undef -- queueMicrotask is available in Node runtime
    queueMicrotask(() => {
      this.readyState = 1;
      this.#emit('open', { data: '' });
    });
  }

  /**
   * Adds event listener
   * @param type - event type
   * @param listener - listener function
   */
  public addEventListener(type: string, listener: WsListener | EventListenerObject, options?: AddEventListenerOptions): void {
    if (typeof listener !== 'function' || options?.signal?.aborted === true) {
      return;
    }

    /**
     * Honours `signal` like a real EventTarget, so aborting it removes the listener
     */
    options?.signal?.addEventListener('abort', () => this.removeEventListener(type, listener), { once: true });

    let set = this.listeners.get(type);

    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }

    set.add(listener);
  }

  /**
   * Removes event listener
   * @param type - event type
   * @param listener - listener function
   */
  /**
   * Number of listeners currently registered for `type`
   * @param type - event type
   */
  public listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  public removeEventListener(type: string, listener: WsListener | EventListenerObject): void {
    if (typeof listener !== 'function') {
      return;
    }

    this.listeners.get(type)?.delete(listener);
  }

  /**
   * Sends data to the server
   * @param data - data to send
   */
  public send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    const raw = typeof data === 'string' ? data : data.toString();
    const message = JSON.parse(raw) as {
      type: MessageType;
      payload: {
        document?: string;
        data?: EditorDocumentSerialized;
      };
    };

    if (message.type === MessageType.Handshake) {
      const handshakePayload = message.payload as HandshakePayload;

      // eslint-disable-next-line no-undef -- queueMicrotask is available in Node runtime
      queueMicrotask(() => {
        this.#emit('message', {
          data: JSON.stringify({
            type: MessageType.Handshake,
            payload: {
              document: handshakePayload.document,
              userId: handshakePayload.userId,
              rev: MockWebSocket.handshakeRev,
              data: MockWebSocket.hasDocument ? handshakePayload.data : undefined,
            },
          }),
        });
      });
    }
  }

  /**
   * Closes websocket connection
   */
  public close(): void {
    this.readyState = 3;
  }

  /**
   * Deliver a server → client WebSocket payload (remote operation, etc.).
   * @param payload - payload to receive from the server
   */
  public receiveFromServer(payload: unknown): void {
    this.#emit('message', { data: JSON.stringify(payload) });
  }

  /**
   * Emits event
   * @param type - event type
   * @param event - event object
   */
  #emit(type: string, event: { data: string }): void {
    this.listeners.get(type)?.forEach((fn) => {
      fn(event);
    });
  }
}
