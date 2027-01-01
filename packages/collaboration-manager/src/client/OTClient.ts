import type { EditorDocumentSerialized } from '@editorjs/sdk';
import { Operation, type SerializedOperation } from '../Operation.js';
import type { HandshakeMessage, HandshakePayload, Message, OperationMessage } from './Message.js';
import { MessageType } from './MessageType.js';

/**
 * Class to send operations to websocket server and process remote operations
 */
export class OTClient {
  /**
   * Current user identifier
   */
  #userId: string | number;

  /**
   * Current document revision: the number of server operations the client has applied.
   * Operations are sent with it, so the server knows which operations the client has not seen
   */
  #rev: number = 0;

  /**
   * Operations the server has not acknowledged yet, oldest first. The one being sent stays at
   * the head until its acknowledgement, so remote operations are transformed against it too.
   * Before the handshake reply they only wait here
   */
  #pendingOperations: Operation[] = [];

  /**
   * Releases every socket listener on close, including one-shot handlers still awaiting a reply
   */
  readonly #controller = new AbortController();

  /**
   * The socket itself, so close() can close it even before it opens
   */
  #socket: WebSocket;

  /**
   * Promise resolving the WebSocket client
   */
  #ws: Promise<WebSocket>;

  /**
   * True if the server has replied to the handshake. Nothing is sent before that, because the reply can replace the document
   */
  #isConnected = false;

  /**
   * True if operation is awaiting acknowledgment
   */
  #awaitingAcknowledgement = false;

  /**
   * Remote operation message callback
   */
  #onRemoteOperation: (op: Operation) => void;

  /**
   * Handshake callback
   */
  #onHandshake: (data?: EditorDocumentSerialized) => void;

  /**
   * Constructor function
   * - initialises socket connection
   * @todo think of offline situation & retries
   * @todo handle close and error events
   * @param serverAddr - address of the websocket server
   * @param userId - current user identifier
   * @param onHandshake - handshake callback
   * @param onRemoteOperation - remote operation callback
   */
  constructor(serverAddr: string, userId: string | number, onHandshake: (data?: EditorDocumentSerialized) => void, onRemoteOperation: (op: Operation) => void) {
    this.#userId = userId;
    this.#onRemoteOperation = onRemoteOperation;
    this.#onHandshake = onHandshake;
    const ws = new WebSocket(serverAddr);

    this.#socket = ws;

    this.#ws = new Promise((resolve) => {
      const { signal } = this.#controller;

      ws.addEventListener('open', () => {
        resolve(ws);
      }, { signal });

      ws.addEventListener('message', (message) => {
        try {
          this.#onMessage(JSON.parse(message.data) as Message<SerializedOperation>);
        } catch (e) {
          console.error('[OTClient] Couldn\'t process a message', message.data);
        }
      }, { signal });
    });
  }

  /**
   * Sends handshake event to the server to connect the client to passed document
   * @param document - serialized document data
   */
  public async connectDocument(document: EditorDocumentSerialized): Promise<void> {
    const ws = await this.#ws;

    /**
     * Handles handshake response
     * @param message - server message
     */
    const onMessage = (message: MessageEvent): void => {
      try {
        const data = JSON.parse(message.data) as HandshakeMessage;

        if (data.type !== MessageType.Handshake) {
          return;
        }

        ws.removeEventListener('message', onMessage);

        this.#rev = data.payload.rev;

        /**
         * The server's document replaces the local one, so operations made before it have nothing to apply to.
         * Others would get them, while their author wouldn't see them anymore
         */
        if (data.payload.data !== undefined) {
          this.#pendingOperations = [];
        }

        this.#onHandshake(data.payload.data);

        this.#isConnected = true;
        void this.#sendNextOperation();
      } catch (e) {
        console.error('[OTClient] Couldn\'t process the handshake message', message.data);
      }
    };

    ws.addEventListener('message', onMessage, { signal: this.#controller.signal });

    ws.send(JSON.stringify({
      type: MessageType.Handshake,
      payload: {
        document: document.identifier,
        userId: this.#userId,
        rev: this.#rev,
        data: document,
      } as HandshakePayload,
    }));
  }

  /**
   * Adds operation to the pending operations array and schedule the send.
   * An operation added before the handshake reply is dropped if the reply brings another document
   * @param operation - operation to send
   */
  public async send(operation: Operation): Promise<void> {
    this.#pendingOperations.push(operation);

    await this.#sendNextOperation();
  }

  /**
   * Closes websocket connection
   */
  public close(): void {
    this.#controller.abort();
    this.#socket.close();
  }

  /**
   * Sends next operation from the pending ops array
   */
  async #sendNextOperation(): Promise<void> {
    if (!this.#isConnected || this.#awaitingAcknowledgement) {
      return;
    }

    /**
     * Rebasing against remote operations could leave queued operations with nothing to change
     */
    while (this.#pendingOperations[0]?.isNeutral) {
      this.#pendingOperations.shift();
    }

    if (this.#pendingOperations.length === 0) {
      return;
    }

    /**
     * Claimed before the first await, so that a concurrent `send` sees the flag and queues
     * instead of reading the same head operation and sending it twice
     */
    this.#awaitingAcknowledgement = true;

    const ws = await this.#ws;

    /**
     * Handles acknowledgment response and sends the next operation
     * @param message - server message
     */
    const onMessage = async (message: MessageEvent): Promise<void> => {
      try {
        const data = JSON.parse(message.data) as Message<SerializedOperation>;

        if (data.type !== MessageType.Operation) {
          return;
        }

        if (data.payload.userId !== this.#userId) {
          return;
        }

        /**
         * Acknowledged, so it stops being pending. The server orders its messages, so whatever arrives after
         * this was ordered after the local operation, and whatever arrived before it was ordered before
         */
        this.#pendingOperations.shift();

        ws.removeEventListener('message', onMessage);

        this.#rev = data.payload.rev + 1;

        this.#awaitingAcknowledgement = false;
        await this.#sendNextOperation();
      } catch (e) {
        console.error('[OTClient] Couldn\'t process the acknowledgement message', message.data);
      }
    };

    ws.addEventListener('message', onMessage, { signal: this.#controller.signal });

    ws.send(JSON.stringify({
      type: MessageType.Operation,
      payload: {
        /**
         * Read, not removed: an operation is pending until acknowledged, and dropping it here left the round trip
         * unguarded, so a remote write to the same value was applied over the local one and never corrected
         */
        ...this.#pendingOperations[0].serialize(),
        /**
         * Set on the message only: the operation itself is also in the undo batch
         */
        rev: this.#rev,
      },
    }));
  }

  /**
   * Handles remote operations from the server
   * @param message - server message with the operation payload
   */
  #onMessage(message: OperationMessage): void {
    if (message.type !== MessageType.Operation) {
      return;
    }

    if (message.payload.userId === this.#userId) {
      return;
    }

    /**
     * The incoming operation doesn't know about pending ones, and they don't know about it. So go through them, oldest first: rebase the pending
     * operation against the incoming one, and transform the incoming operation against the pending one as it was before that.
     * The server will put pending operations after the incoming one, so they are later
     */
    let operation: Operation = Operation.from(message.payload);

    this.#pendingOperations = this.#pendingOperations.map((pendingOperation) => {
      const rebasedOperation = pendingOperation.transform(operation);

      operation = operation.transform(pendingOperation, true);

      return rebasedOperation;
    });

    this.#rev = message.payload.rev + 1;

    /**
     * We don't send neutral operations to the collaboration manager because their apply does not change the model
     * No need to process neutral operations on the client side
     */
    if (operation.isNeutral) {
      return;
    }

    this.#onRemoteOperation(operation);
  }
}
