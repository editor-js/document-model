/* eslint-disable @typescript-eslint/no-magic-numbers, jsdoc/require-jsdoc */
import { CollaborationManager, type HandshakePayload, type Message, MessageType, Operation, type SerializedOperation } from '@editorjs/collaboration-manager';
import { EditorJSModel } from '@editorjs/model';
import type { BlockNodeSerialized, InsertRemoveDataParams, ModifyDataParams, EditorAPI, EditorDocumentSerialized, EditorjsPluginParams, InlineToolData, InlineToolName, ModelEvents } from '@editorjs/sdk';
import { CoreEventType, createDataKey, createPluginDataName, EventBus, EventType } from '@editorjs/sdk';
import { DocumentManager } from './DocumentManager.js';

const documentId = 'document';
const dataKey = createDataKey('text');
const pluginName = createPluginDataName('anchors');
const linkTool = 'link' as InlineToolName;

type SocketListener = (event: { data: string }) => unknown;

/**
 * Creates a serialized paragraph
 * @param value - text of the paragraph
 * @param id - block id
 */
function paragraph(value: string, id: string): BlockNodeSerialized {
  return {
    id,
    name: 'paragraph',
    plugins: {},
    data: {
      text: {
        $t: 't',
        value,
        fragments: [],
      },
    },
  } as unknown as BlockNodeSerialized;
}

/**
 * Lets every promise callback run
 */
async function flush(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

/**
 * Socket which keeps messages in both directions until the test delivers them, so the test decides what is concurrent
 */
class ManualSocket {
  /**
   * Last created socket
   */
  public static last: ManualSocket;

  /**
   * Messages sent by the client and not received by the server yet
   */
  public readonly toServer: string[] = [];

  /**
   * Messages sent by the server and not received by the client yet
   */
  public readonly toClient: string[] = [];

  /**
   * Listeners by event type
   */
  readonly #listeners = new Map<string, Set<SocketListener>>();

  /**
   * Opens the socket
   */
  constructor() {
    ManualSocket.last = this;

    setImmediate(() => this.#emit('open', ''));
  }

  /**
   * Adds an event listener
   * @param type - 'open' or 'message'
   * @param listener - function to call on the event
   */
  public addEventListener(type: string, listener: SocketListener): void {
    this.#listeners.set(type, (this.#listeners.get(type) ?? new Set()).add(listener));
  }

  /**
   * Removes an event listener
   * @param type - 'open' or 'message'
   * @param listener - function to stop calling
   */
  public removeEventListener(type: string, listener: SocketListener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  /**
   * Sends a message to the server
   * @param data - serialized message
   */
  public send(data: string): void {
    this.toServer.push(data);
  }

  /**
   * Closes the socket
   */
  public close(): void {
    this.#listeners.clear();
  }

  /**
   * Gives the client the oldest message from the server
   */
  public deliver(): void {
    this.#emit('message', this.toClient.shift()!);
  }

  /**
   * Calls the listeners
   * @param type - event type
   * @param data - serialized message
   */
  #emit(type: string, data: string): void {
    [...this.#listeners.get(type) ?? []].forEach(listener => listener({ data }));
  }
}

/**
 * Connected editor: a model with a CollaborationManager, which owns an OTClient
 */
interface Client {
  userId: string;
  model: EditorJSModel;
  manager: CollaborationManager;
  socket: ManualSocket;
}

/**
 * Server with a real DocumentManager. Handles messages the way OTServer does
 */
class Room {
  /**
   * Document on the server
   */
  public readonly server = new DocumentManager(documentId);

  /**
   * Connected clients
   */
  public readonly clients: Client[] = [];

  /**
   * Initial blocks of the document
   */
  readonly #blocks: BlockNodeSerialized[];

  /**
   * Creates a room with an empty history
   * @param blocks - what the first client will bring to the server
   */
  constructor(blocks: BlockNodeSerialized[]) {
    this.#blocks = blocks;
  }

  /**
   * Creates a room with one paragraph and two clients
   * @param text - text of the paragraph
   */
  public static async withText(text: string): Promise<{
    room: Room;
    a: Client;
    b: Client;
  }> {
    const room = new Room([paragraph(text, 'first')]);

    return {
      room,
      a: await room.join('a'),
      b: await room.join('b'),
    };
  }

  /**
   * Connects a new client
   * @param userId - user identifier
   * @param early - what the client does before the server replies to the handshake
   * @param early.blocks - local copy of the document, for a client which isn't the first
   * @param early.beforeOpen - called before the connection opens
   * @param early.beforeReply - called when the handshake has been sent
   */
  public async join(userId: string, early: {
    blocks?: BlockNodeSerialized[];
    beforeOpen?: (model: EditorJSModel) => void;
    beforeReply?: (model: EditorJSModel) => void;
  } = {}): Promise<Client> {
    const model = new EditorJSModel(userId, { identifier: documentId });
    const eventBus = new EventBus();

    if (this.clients.length === 0) {
      model.initializeDocument({ blocks: this.#blocks });
    } else if (early.blocks !== undefined) {
      model.initializeDocument({ blocks: early.blocks });
    }

    const manager = new CollaborationManager({
      config: {
        userId,
        documentId,
        collaborationServer: 'ws://test.invalid',
      },
      eventBus,
      api: {
        document: {
          get data(): EditorDocumentSerialized {
            return model.serialized;
          },
          onUpdate(callback: (event: ModelEvents) => void) {
            model.addEventListener(EventType.Changed, callback);

            return () => model.removeEventListener(EventType.Changed, callback as unknown as EventListener);
          },
          insertData: ({ userId: author, index, data }: InsertRemoveDataParams) => model.insertData(author, index, data as string),
          removeData: ({ userId: author, index, data }: InsertRemoveDataParams) => model.removeData(author, index, data as string),
          modifyData: ({ userId: author, index, data }: ModifyDataParams) => model.modifyData(author, index, data),
        },
        blocks: {
          render: (document: EditorDocumentSerialized) => model.initializeDocument(document),
        },
      } as unknown as EditorAPI,
    } as unknown as EditorjsPluginParams);

    eventBus.dispatchEvent(new CustomEvent(`core:${CoreEventType.Ready}`));

    const client = {
      userId,
      model,
      manager,
      socket: ManualSocket.last,
    };

    early.beforeOpen?.(model);
    await flush();
    early.beforeReply?.(model);
    await flush();
    await this.receive(client);
    this.clients.push(client);
    await this.deliver(client);

    return client;
  }

  /**
   * Makes the server process the oldest message of each passed client, in the passed order
   * @param clients - clients to take messages from
   */
  public async receive(...clients: Client[]): Promise<void> {
    for (const { socket } of clients) {
      const message = JSON.parse(socket.toServer.shift()!) as Message;

      if (message.type === MessageType.Handshake) {
        const { data, ...payload } = message.payload as HandshakePayload;
        const isFirst = this.clients.length === 0;

        if (isFirst) {
          this.server.initializeDocument(data!);
        }

        socket.toClient.push(JSON.stringify({
          type: MessageType.Handshake,
          payload: {
            ...payload,
            rev: this.server.currentRev,
            data: isFirst ? undefined : this.server.currentModelState(),
          },
        }));

        continue;
      }

      const processed = await this.server.process(Operation.from(message.payload as SerializedOperation));

      expect(processed).not.toBeNull();

      this.clients.forEach(client => client.socket.toClient.push(JSON.stringify({
        type: MessageType.Operation,
        payload: processed!.serialize(),
      })));
    }
  }

  /**
   * Gives each passed client every message the server has sent to it
   * @param clients - clients to deliver messages to
   */
  public async deliver(...clients: Client[]): Promise<void> {
    for (const { socket } of clients) {
      while (socket.toClient.length > 0) {
        socket.deliver();
        await flush();
      }
    }
  }

  /**
   * Exchanges messages until nothing is left
   */
  public async settle(): Promise<void> {
    await flush();

    while (this.clients.some(({ socket }) => socket.toServer.length > 0 || socket.toClient.length > 0)) {
      await this.receive(...this.clients.filter(({ socket }) => socket.toServer.length > 0));
      await this.deliver(...this.clients);
    }
  }

  /**
   * Returns the blocks held by the server and by each client
   * @param withFormats - whether to include formatting
   */
  public states(withFormats = true): string[] {
    return [this.server.currentModelState(), ...this.clients.map(({ model }) => model.serialized)]
      .map(({ blocks }) => JSON.stringify(blocks, (key, value: unknown) => {
        if (key === 'fragments' && !withFormats) {
          return undefined;
        }

        /**
         * Order of plugin data keys depends on the order they were written in and has no meaning
         */
        return key === (pluginName as string) ? Object.entries(value as object).sort(([one], [other]) => one.localeCompare(other)) : value;
      }));
  }

  /**
   * Checks that everyone holds the same document, and returns it
   */
  public converged(): BlockNodeSerialized[] {
    const [server, ...clients] = this.states();

    clients.forEach(client => expect(client).toBe(server));

    return this.server.currentModelState().blocks;
  }

  /**
   * Checks that everyone holds the same document, and returns texts of its blocks
   */
  public texts(): string[] {
    return this.converged().map(block => (block.data.text as { value: string }).value);
  }

  /**
   * Checks that everyone holds the same document, and returns formatting of its first block as `href:start-end`
   */
  public links(): string[] {
    const { fragments } = this.converged()[0].data.text as {
      fragments: {
        tool: string;
        range: [number, number];
        data?: { href?: string };
      }[];
    };

    return fragments.map(({ tool, range, data }) => `${data?.href ?? tool}:${range.join('-')}`);
  }
}

/**
 * Inserts text as the client's user
 * @param client - client to change
 * @param text - what to insert
 * @param start - position
 */
function insert({ model, userId }: Client, text: string, start: number): void {
  model.insertText(userId, 0, dataKey, text, start);
}

/**
 * Removes text as the client's user
 * @param client - client to change
 * @param start - start of the range
 * @param end - end of the range
 */
function remove({ model, userId }: Client, start: number, end: number): void {
  model.removeText(userId, 0, dataKey, start, end);
}

/**
 * Adds a link as the client's user
 * @param client - client to change
 * @param href - link URL
 * @param start - start of the range
 * @param end - end of the range
 */
function link({ model, userId }: Client, href: string, start: number, end: number): void {
  model.format(userId, 0, dataKey, linkTool, start, end, { href } as unknown as InlineToolData);
}

/**
 * Moves a block the way BlockManager does: removes it and adds it again
 * @param client - client to change
 * @param from - index of the block
 * @param to - index to move the block to
 */
function move({ model, userId }: Client, from: number, to: number): void {
  const block = model.serialized.blocks[from];

  model.removeBlock(userId, from);
  model.addBlock(userId, block, to);
}

describe('Convergence of clients and the server', () => {
  const OriginalWebSocket = globalThis.WebSocket;
  const originalConsoleError = console.error;
  let errors: string[] = [];
  let rooms: Room[] = [];

  beforeEach(() => {
    globalThis.WebSocket = ManualSocket as unknown as typeof WebSocket;
    errors = [];
    rooms = [];

    /**
     * OTClient reports a failed message to the console only. CollaborationManager also reports events it has no operations for
     * @param args - values to print
     */
    console.error = (...args: unknown[]) => {
      if (args[0] !== 'Unknown event type') {
        errors.push(args.map(String).join(' '));
      }
    };
  });

  afterEach(() => {
    rooms.forEach(room => room.clients.forEach(({ manager }) => manager.destroy()));
    globalThis.WebSocket = OriginalWebSocket;
    console.error = originalConsoleError;

    expect(errors).toEqual([]);
  });

  /**
   * Creates a room with one paragraph, and lets two clients edit it concurrently
   * @param text - initial text
   * @param order - whose operations the server processes first
   * @param editA - what the client A does
   * @param editB - what the client B does
   */
  async function concurrently(text: string, order: string, editA: (client: Client) => void, editB: (client: Client) => void): Promise<Room> {
    const { room, a, b } = await Room.withText(text);

    rooms.push(room);

    editA(a);
    editB(b);
    await flush();
    await room.receive(...order === 'A first' ? [a, b] : [b, a]);
    await room.settle();

    return room;
  }

  it('should converge when a remote insert arrives while an operation is in flight', async () => {
    const { room, a, b } = await Room.withText('hello');

    rooms.push(room);

    insert(a, 'A', 5);
    insert(b, 'B', 0);
    await flush();
    await room.receive(b);
    await room.deliver(a);
    await room.settle();

    expect(room.texts()).toEqual(['BhelloA']);
  });

  it('should rebase a queued operation against a remote insert', async () => {
    const { room, a, b } = await Room.withText('hello');

    rooms.push(room);

    insert(a, 'A', 5);
    insert(a, '!', 6);
    insert(b, 'B', 0);
    await flush();
    await room.receive(b);
    await room.deliver(a);
    await room.settle();

    expect(room.texts()).toEqual(['BhelloA!']);
  });

  it('should converge when a remote insert arrives with one operation in flight and two queued', async () => {
    const { room, a, b } = await Room.withText('hello');

    rooms.push(room);

    insert(a, 'xx', 0);
    insert(a, 'y', 3);
    insert(a, 'z', 8);
    insert(b, 'R', 2);
    await flush();
    await room.receive(b);
    await room.deliver(a);
    await room.settle();

    expect(room.texts()).toEqual(['xxhyeRlloz']);
  });

  it('should let a client join a document that already has a history', async () => {
    const { room, a, b } = await Room.withText('hello');

    rooms.push(room);

    insert(a, '1', 0);
    remove(b, 0, 2);
    await room.settle();

    const c = await room.join('c');

    insert(c, 'C', 4);
    insert(a, 'A', 4);
    await room.settle();

    expect(room.texts()).toEqual(['1lloAC']);
  });

  describe.each(['beforeOpen', 'beforeReply'])('when a user types %s', (moment) => {
    /**
     * Types at the beginning of the document
     * @param author - user identifier
     */
    const type = (author: string): Parameters<Room['join']>[1] => ({
      blocks: [paragraph('local copy', 'first')],
      [moment]: (model: EditorJSModel) => model.insertText(author, 0, dataKey, 'ZZ', 0),
    });

    it('should drop the text if the server already has the document, and sync what is typed later', async () => {
      const room = new Room([paragraph('hello', 'first')]);

      rooms.push(room);

      const a = await room.join('a');

      insert(a, '1', 0);
      await room.settle();

      const b = await room.join('b', type('b'));

      await room.settle();

      expect(room.texts()).toEqual(['1hello']);

      insert(b, 'B', 0);
      await room.settle();

      expect(room.texts()).toEqual(['B1hello']);

      b.manager.undo();
      b.manager.undo();
      await room.settle();

      expect(room.texts()).toEqual(['1hello']);
    });

    it('should keep the text of the user who opens the document first', async () => {
      const room = new Room([paragraph('hello', 'first')]);

      rooms.push(room);

      await room.join('a', type('a'));
      await room.join('b');
      await room.settle();

      expect(room.texts()).toEqual(['ZZhello']);
    });
  });

  describe.each(['A first', 'B first'])('when the server processes %s', (order) => {
    /**
     * Picks the result by the order
     * @param aFirst - expected when A's operation is processed first
     * @param bFirst - expected when B's operation is processed first
     */
    const byOrder = <T>(aFirst: T, bFirst: T): T => order === 'A first' ? aFirst : bFirst;

    it.each([
      ['inserts at the same position', (a: Client) => insert(a, 'A', 2), (b: Client) => insert(b, 'BB', 2), byOrder('heABBllo', 'heBBAllo')],
      ['an insert inside the span of another one', (a: Client) => insert(a, 'abc', 2), (b: Client) => insert(b, 'Z', 3), 'heabclZlo'],
      ['an insert inside of a deleted range', (a: Client) => remove(a, 1, 4), (b: Client) => insert(b, 'Q', 2), 'ho'],
      ['a long insert inside of a deleted range', (a: Client) => insert(a, 'QQQQ', 2), (b: Client) => remove(b, 1, 4), 'ho'],
      ['a delete right after an insert', (a: Client) => insert(a, 'abc', 1), (b: Client) => remove(b, 2, 4), 'habceo'],
      ['overlapping deletes', (a: Client) => remove(a, 0, 3), (b: Client) => remove(b, 2, 4), 'o'],
      ['the same delete', (a: Client) => remove(a, 1, 4), (b: Client) => remove(b, 1, 4), 'ho'],
    ])('should converge on %s', async (_, editA, editB, expected) => {
      const room = await concurrently('hello', order, editA, editB);

      expect(room.texts()).toEqual([expected]);
    });

    it.each([
      ['the same range', (a: Client) => link(a, 'a', 0, 5), (b: Client) => link(b, 'b', 0, 5), byOrder(['b:0-5'], ['a:0-5'])],
      ['partly overlapping ranges', (a: Client) => link(a, 'a', 0, 5), (b: Client) => link(b, 'b', 2, 8), byOrder(['a:0-2', 'b:2-8'], ['a:0-5', 'b:5-8'])],
      ['a range inside of another one', (a: Client) => link(a, 'a', 0, 8), (b: Client) => link(b, 'b', 2, 5), byOrder(['a:0-2', 'b:2-5', 'a:5-8'], ['a:0-8'])],
      [
        'a removed link',
        ({ model, userId }: Client) => model.unformat(userId, 0, dataKey, linkTool, 0, 5),
        (b: Client) => link(b, 'b', 0, 5),
        byOrder(['b:0-5'], []),
      ],
      [
        'different tools',
        ({ model, userId }: Client) => model.format(userId, 0, dataKey, 'bold' as InlineToolName, 0, 5),
        (b: Client) => link(b, 'b', 0, 5),
        ['bold:0-5', 'b:0-5'],
      ],
    ])('should converge on links: %s', async (_, editA, editB, expected) => {
      const { room, a, b } = await Room.withText('hello world');

      rooms.push(room);

      link(a, 'initial', 0, 5);
      a.model.unformat(a.userId, 0, dataKey, linkTool, 0, expected.includes('bold:0-5') ? 5 : 0);
      await room.settle();

      editA(a);
      editB(b);
      await flush();
      await room.receive(...order === 'A first' ? [a, b] : [b, a]);
      await room.settle();

      expect(room.links()).toEqual(expected);
    });

    it('should keep a block inserted where another one is deleted', async () => {
      const room = new Room([paragraph('one', '1'), paragraph('two', '2')]);

      rooms.push(room);

      const a = await room.join('a');
      const b = await room.join('b');

      a.model.addBlock('a', paragraph('new', 'n'), 1);
      b.model.removeBlock('b', 1);
      await flush();
      await room.receive(...order === 'A first' ? [a, b] : [b, a]);
      await room.settle();

      expect(room.texts()).toEqual(['one', 'new']);
    });

    it('should order blocks inserted at the same index', async () => {
      const room = await concurrently(
        'first',
        order,
        ({ model }) => model.addBlock('a', paragraph('A', 'a'), 1),
        ({ model }) => model.addBlock('b', paragraph('B', 'b'), 1)
      );

      expect(room.texts()).toEqual(byOrder(['first', 'A', 'B'], ['first', 'B', 'A']));
    });

    describe('when several users insert the same block', () => {
      /**
       * Creates a room with blocks 1, 2 and 3 and three clients
       */
      const createRoom = async (): Promise<[Room, Client, Client, Client]> => {
        const room = new Room([paragraph('one', '1'), paragraph('two', '2'), paragraph('three', '3')]);

        rooms.push(room);

        return [room, await room.join('a'), await room.join('b'), await room.join('c')];
      };

      /**
       * Creates a room where every passed client has deleted the block 2 before receiving the operations of others
       * @param users - ids of the clients, one letter each
       */
      const createRoomWithDeletedBlock = async (users = 'ab'): Promise<[Room, Client, Client, Client]> => {
        const [room, ...clients] = await createRoom();

        clients.filter(({ userId }) => users.includes(userId)).forEach(({ model, userId }) => model.removeBlock(userId, 1));
        await room.settle();

        return [room, ...clients];
      };

      /**
       * Makes the server process one operation of A and one of B in the tested order, and then the rest
       * @param room - where to exchange messages
       * @param a - client whose operation goes first when the order is `A first`
       * @param b - client whose operation goes first otherwise
       */
      const settleInOrder = async (room: Room, a: Client, b: Client): Promise<void> => {
        await flush();
        await room.receive(...order === 'A first' ? [a, b] : [b, a]);
        await room.settle();
      };

      it.each(['ab', 'abc'])('should restore a block once when users %s undo its deletion', async (users) => {
        const [room, a, b, c] = await createRoomWithDeletedBlock(users);

        [a, b, c].filter(({ userId }) => users.includes(userId)).forEach(({ manager }) => manager.undo());
        await settleInOrder(room, a, b);

        expect(room.texts()).toEqual(['one', 'two', 'three']);

        /**
         * The document can still be edited and the block deleted
         */
        insert(c, '!', 3);
        a.model.removeBlock('a', 1);
        await room.settle();

        expect(room.texts()).toEqual(['one!', 'three']);
      });

      it('should restore a block once when one user undoes and another one redoes', async () => {
        const [room, a, b] = await createRoom();

        a.model.addBlock('a', paragraph('new', 'n'), 1);
        await room.settle();
        a.manager.undo();
        b.model.removeBlock('b', 1);
        await room.settle();

        a.manager.redo();
        b.manager.undo();
        await settleInOrder(room, a, b);

        expect(room.texts()).toEqual(['one', 'new', 'two', 'three']);
      });

      it('should drop the undo of a block which has already been restored', async () => {
        const [room, a, b] = await createRoom();

        insert(b, 'B', 0);
        await room.settle();
        a.model.removeBlock('a', 1);
        b.model.removeBlock('b', 1);
        await room.settle();

        a.manager.undo();
        await room.settle();
        b.manager.undo();
        await room.settle();

        expect(room.texts()).toEqual(['one', 'two', 'three']);
      });

      it('should keep the content which was restored first', async () => {
        const [room, a, b] = await createRoom();

        a.model.removeBlock('a', 1);
        b.model.insertText('b', 1, dataKey, 'B', 0);
        b.model.removeBlock('b', 1);
        await room.settle();

        a.manager.undo();
        b.manager.undo();
        await settleInOrder(room, a, b);

        expect(room.texts()).toEqual(['one', byOrder('two', 'Btwo'), 'three']);
      });

      it('should keep what users type in the restored block', async () => {
        const [room, a, b, c] = await createRoomWithDeletedBlock();

        a.manager.undo();
        await flush();
        await room.receive(a);
        await room.deliver(c);
        c.model.insertText('c', 1, dataKey, 'C', 0);
        b.manager.undo();
        b.model.insertText('b', 1, dataKey, 'B', 3);
        await flush();
        await room.receive(...order === 'A first' ? [c, b] : [b, c]);
        await room.settle();

        expect(room.texts()).toEqual(['one', 'CtwoB', 'three']);
      });

      it.each<[string, (client: Client) => void, string[]]>([
        ['inserts a block at the same index', ({ model }) => model.addBlock('c', paragraph('new', 'n'), 1), ['one', 'two', 'new', 'three']],
        ['deletes the block before', ({ model }) => model.removeBlock('c', 0), ['two', 'three']],
        ['deletes the block after', ({ model }) => model.removeBlock('c', 1), ['one', 'two']],
      ])('should restore a block once while another user %s', async (_name, edit, expected) => {
        const [room, a, b, c] = await createRoomWithDeletedBlock();

        a.manager.undo();
        b.manager.undo();
        edit(c);
        await settleInOrder(room, a, b);

        expect(room.texts()).toEqual(expected);
      });

      it('should keep one block when a user undoes and redoes before the reply', async () => {
        const [room, a, b] = await createRoomWithDeletedBlock();

        a.manager.undo();
        b.manager.undo();
        b.manager.redo();
        b.manager.undo();
        await settleInOrder(room, a, b);

        expect(room.texts()).toEqual(['one', 'two', 'three']);
      });

      it('should move a block to one place when two users move it', async () => {
        const [room, a, b] = await createRoom();

        move(a, 0, 2);
        move(b, 0, 1);
        await flush();

        /**
         * Each move is two operations, sent one after another. Both operations of the first user are processed before those of the other one
         */
        const [first, second] = order === 'A first' ? [a, b] : [b, a];

        await room.receive(first);
        await room.deliver(first);
        await room.receive(first, second);
        await room.settle();

        expect(room.texts()).toEqual(byOrder(['two', 'three', 'one'], ['two', 'one', 'three']));
      });
    });

    it('should keep the later of two writes to the same plugin data key', async () => {
      const room = await concurrently(
        'hello',
        order,
        ({ model }) => model.updatePluginData('a', 0, pluginName, { color: 'red' }),
        ({ model }) => model.updatePluginData('b', 0, pluginName, { color: 'blue' })
      );

      expect(room.converged()[0].plugins).toEqual({ anchors: { color: byOrder('blue', 'red') } });
    });
  });

  describe('random sessions of three clients', () => {
    const SESSIONS = 60;
    const TIMEOUT = 30_000;

    /**
     * Seeded random numbers generator, so a failed session can be repeated
     * @param seed - session number
     */
    const createRandom = (seed: number): (max: number) => number => {
      let state = seed * 7919 + 1;

      return (max) => {
        state = (state * 48271) % 2147483647;

        return state % max;
      };
    };

    /**
     * Runs a session where clients edit, undo and redo, and messages are delivered at random moments
     * @param seed - session number
     * @param kinds - kinds of edits to make
     */
    const run = async (seed: number, kinds: ('text' | 'link' | 'blocks' | 'move' | 'plugin' | 'history')[]): Promise<Room> => {
      const random = createRandom(seed);
      const room = new Room([paragraph('hello', '1'), paragraph('world', '2')]);

      for (const userId of ['a', 'b', 'c']) {
        await room.join(userId);
      }

      for (let step = 0; step < 40; step++) {
        const client = room.clients[random(3)];
        const { model, manager, userId, socket } = client;

        if (random(2) === 0) {
          if (random(2) === 0 && socket.toServer.length > 0) {
            await room.receive(client);
          } else if (socket.toClient.length > 0) {
            socket.deliver();
            await flush();
          }

          continue;
        }

        const block = random(Math.max(model.length, 1));
        const length = model.length > 0 ? model.getText(block, dataKey).length : 0;
        const start = random(length + 1);
        const end = Math.min(length, start + 1 + random(3));

        switch (kinds[random(kinds.length)]) {
          case 'text':
            if (model.length > 0 && random(3) > 0) {
              model.insertText(userId, block, dataKey, `${userId}${step}`.slice(0, 1 + random(3)), start);
            } else if (end > start) {
              model.removeText(userId, block, dataKey, start, end);
            }
            break;
          case 'link':
            if (end > start && random(3) > 0) {
              model.format(userId, block, dataKey, linkTool, start, end, { href: `${userId}${step}` } as unknown as InlineToolData);
            } else if (end > start) {
              model.unformat(userId, block, dataKey, linkTool, start, end);
            }
            break;
          case 'blocks':
            if (model.length < 2 || random(2) === 0) {
              model.addBlock(userId, paragraph('new', `${userId}${step}`), random(model.length + 1));
            } else {
              model.removeBlock(userId, block);
            }
            break;
          case 'move':
            if (model.length > 1) {
              move(client, block, random(model.length - 1));
            }
            break;
          case 'plugin':
            if (model.length > 0) {
              model.updatePluginData(userId, block, pluginName, { [['color', 'label'][random(2)]]: `${userId}${step}` });
            }
            break;
          case 'history':
            if (random(3) > 0) {
              manager.undo();
            } else {
              manager.redo();
            }
            break;
        }

        await flush();
      }

      await room.settle();
      room.clients.forEach(({ manager }) => manager.destroy());

      return room;
    };

    /**
     * Runs sessions and returns numbers of those which ended with different documents
     * @param kinds - kinds of edits to make
     * @param withFormats - whether to compare formatting
     */
    const diverged = async (kinds: Parameters<typeof run>[1], withFormats: boolean): Promise<string[]> => {
      const failures: string[] = [];

      for (let seed = 1; seed <= SESSIONS; seed++) {
        const states = (await run(seed, kinds)).states(withFormats);

        if (new Set(states).size > 1) {
          failures.push(`session ${seed}: ${states.join(' !== ')}`);
        }
      }

      return failures;
    };

    /**
     * Formats are not compared here because of the known limitation on text typed next to a concurrently changed range
     */
    it('should converge on text, blocks and plugin data', async () => {
      expect(await diverged(['text', 'text', 'link', 'blocks', 'plugin'], false)).toEqual([]);
    }, TIMEOUT);

    it('should converge on text and plugin data with undo and redo', async () => {
      expect(await diverged(['text', 'text', 'link', 'plugin', 'history'], false)).toEqual([]);
    }, TIMEOUT);

    it('should converge on moved blocks', async () => {
      expect(await diverged(['text', 'blocks', 'move'], false)).toEqual([]);
    }, TIMEOUT);

    it('should converge on blocks with undo and redo', async () => {
      expect(await diverged(['text', 'blocks', 'move', 'history', 'history'], false)).toEqual([]);
    }, TIMEOUT);

    it('should converge on formatting with undo and redo', async () => {
      expect(await diverged(['link', 'link', 'plugin', 'history'], true)).toEqual([]);
    }, TIMEOUT);
  });
});
