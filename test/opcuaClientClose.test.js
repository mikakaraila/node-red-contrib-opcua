const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("closing the node disconnects the client", async () => {
  const h = createClientNode();
  let done = 0;
  await h.connect();
  await h.handlers.close(() => { done++; });
  await settle();
  assert.equal(h.log.disconnects, 1, "the client must be disconnected, otherwise every redeploy leaves a connection on the server");
  assert.equal(done, 1);
  process.removeAllListeners("unhandledRejection");
});

test("closing the node twice while it disconnects does not disconnect twice", async () => {
  const h = createClientNode();
  h.state.disconnectDelay = true;
  let done = 0;
  await h.connect();
  const first = h.handlers.close(() => { done++; });
  const second = h.handlers.close(() => { done++; });
  await Promise.all([first, second]);
  await settle();
  assert.equal(h.log.disconnects, 1);
  assert.equal(done, 2, "both close calls must finish");
  process.removeAllListeners("unhandledRejection");
});
