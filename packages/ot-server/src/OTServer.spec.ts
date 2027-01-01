import { EventEmitter } from 'events';
import { type Message, MessageType } from '@editorjs/collaboration-manager';
import { OTServer } from './OTServer.js';

const mockServer = new EventEmitter();

jest.mock('ws', () => ({
  /**
   * Replaces the real server, so the spec doesn't open a port
   */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- the real module exports a class
  WebSocketServer: jest.fn(() => mockServer),
}));

const BAD_REQUEST_CODE = 4400;
const MISSING_BLOCK_INDEX = 9;

/**
 * Lets every promise callback run
 */
async function flush(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

/**
 * Connection of a client
 */
class Connection extends EventEmitter {
  /**
   * Messages the server has sent
   */
  public readonly received: Message[] = [];

  /**
   * Code the server has closed the connection with
   */
  public closeCode: number | undefined;

  /**
   * Connects to the server
   */
  constructor() {
    super();
    mockServer.emit('connection', this);
  }

  /**
   * Called by the server to send a message
   * @param message - serialized message
   */
  public send(message: string): void {
    this.received.push(JSON.parse(message) as Message);
  }

  /**
   * Called by the server to close the connection
   * @param code - reason
   */
  public close(code: number): void {
    this.closeCode = code;
    this.emit('close');
  }

  /**
   * Sends a message to the server
   * @param message - message, or a string to send as it is
   */
  public async say(message: unknown): Promise<void> {
    this.emit('message', typeof message === 'string' ? message : JSON.stringify(message));
    await flush();
  }

  /**
   * Asks the server for the document
   * @param text - text of the block the client brings
   * @param ids - ids of the blocks the client brings
   */
  public async handshake(text: string, ids = ['1']): Promise<void> {
    await this.say({
      type: MessageType.Handshake,
      payload: {
        document: 'document',
        data: {
          blocks: ids.map(id => ({
            id,
            name: 'paragraph',
            data: {
              text: {
                $t: 't',
                value: text,
                fragments: [],
              },
            },
          })),
        },
      },
    });
  }

  /**
   * Inserts text at the start of an input
   * @param blockIndex - which block to change, counting from zero
   * @param key - which input to change
   */
  public async insert(blockIndex: number, key = 'text'): Promise<void> {
    await this.say({
      type: MessageType.Operation,
      payload: {
        type: 'insert',
        index: JSON.stringify({
          k: 'text',
          b: blockIndex,
          data: key,
          r: [0, 0],
          id: 'document',
        }),
        data: { payload: '!' },
        userId: 'user',
        rev: 0,
      },
    });
  }
}

describe('OTServer', () => {
  let consoleError: jest.SpyInstance;

  beforeEach(() => {
    mockServer.removeAllListeners();
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    new OTServer().start();
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it('should send an operation to every client', async () => {
    const a = new Connection();
    const b = new Connection();

    await a.handshake('hello');
    await b.handshake('');
    await a.insert(0);

    expect([a, b].map(({ received }) => received.map(({ type }) => type))).toEqual([
      [MessageType.Handshake, MessageType.Operation],
      [MessageType.Handshake, MessageType.Operation],
    ]);
  });

  it.each([
    ['a missing block', MISSING_BLOCK_INDEX, 'text'],
    ['a key with brackets', 0, 'items[0]'],
  ])('should close only the connection which sends an operation on %s', async (_name, blockIndex, key) => {
    const a = new Connection();
    const b = new Connection();

    await a.handshake('hello');
    await b.handshake('');
    await a.insert(blockIndex, key);

    expect(a.closeCode).toBe(BAD_REQUEST_CODE);
    expect(b.closeCode).toBeUndefined();

    await b.insert(0);

    expect(b.received.map(({ type }) => type)).toEqual([MessageType.Handshake, MessageType.Operation]);
  });

  it('should close the connection which sends an operation on an unknown document', async () => {
    const a = new Connection();

    await a.insert(0);

    expect(a.closeCode).toBe(BAD_REQUEST_CODE);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('should close the connection which sends something other than JSON', async () => {
    const a = new Connection();

    await a.say('not JSON');

    expect(a.closeCode).toBe(BAD_REQUEST_CODE);
  });

  it('should let the next client bring the document when the first one is invalid', async () => {
    const a = new Connection();
    const b = new Connection();
    const c = new Connection();

    await a.handshake('invalid', ['1', '1']);
    await b.handshake('hello');
    await c.handshake('');

    expect(a.closeCode).toBe(BAD_REQUEST_CODE);
    expect(b.received).toHaveLength(1);
    expect(c.received[0].payload).toMatchObject({ data: { blocks: [{ data: { text: { value: 'hello' } } }] } });
  });
});
