const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

for (const [label, markSession] of [
  ["invalid channel", (session) => { session.isChannelValid = () => false; }],
  ["reconnecting", (session) => { session.isReconnecting = true; }],
]) {
  test(`an input on a ${label} session resets the client and reports the terminated session`, async () => {
    const h = createClientNode();
    try {
      await h.connect();
      const firstClient = h.node.client;
      markSession(h.node.session);

      h.send({ topic: "ns=2;s=Temperature", payload: "" });
      await settle(10);

      assert.equal(h.log.read.length, 0, "the action must not run on a terminated session");
      assert.ok(
        h.sent.some((parts) => Array.isArray(parts) && parts[1] && parts[1].error === "terminated OPC UA Session"),
        `the terminated session must be reported: ${JSON.stringify(h.sent)}`
      );
      assert.notEqual(h.node.client, firstClient, "the client must be recreated");
      assert.equal(h.log.clientsCreated, 2);
    } finally {
      await h.dispose();
    }
  });
}
