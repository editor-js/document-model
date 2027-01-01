## Bug

A user who joins a document others already have open can type before the server replies to the handshake. The reply replaces their document with the server's one, so what they typed disappears. But `OTClient` sends these operations after the reply anyway: everyone else gets the text, its author doesn't, and the documents differ until the author joins again.

## Fix

- `OTClient` queues operations made before the reply, and sends nothing until it arrives. If the reply brings a document, the queued operations are dropped. If it doesn't, because the user is the first to open the document, they are sent.
- Not covered: the text is still lost for its author, as it is now. Keeping it, or not letting the user type before the reply, is a separate task.
