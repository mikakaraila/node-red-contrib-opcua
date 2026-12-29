// An action that fails must be reported on the node. It must never become an unhandled promise
// rejection: that terminates the whole Node-RED process.

const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

const failingActions = [
  ["readfile with an invalid nodeId", { action: "readfile", topic: "foo" }, /coerced to a nodeId/],
  ["acknowledge with an invalid conditionId", { action: "acknowledge", topic: "ns=2;s=a", conditionId: "0xe0a58e64c3b4" }, /coerced to a nodeId/],
  ["write with an invalid nodeId", { action: "write", topic: "ns=abc", payload: 1, datatype: "Int32" }, /coerced to a nodeId/],
  ["subscribe multiple with a payload that cannot be iterated", { action: "subscribe", topic: "multiple", payload: 5 }, /not iterable/],
  ["events with an invalid eventTypeIds", { action: "events", topic: "ns=0;i=2253", eventTypeIds: "foo" }, /coerced to a nodeId/],
];

for (const [name, msg, expected] of failingActions) {
  test(`${name} is reported and does not become an unhandled rejection`, async () => {
    const h = createClientNode();
    try {
      await h.connect();
      h.send({ ...msg });
      await settle();
      // a subscription handles its first item when it has started
      h.subscriptions.forEach((sub) => sub.emit("started"));
      await settle();
      assert.equal(h.unhandled.length, 0, "unhandled rejection: " + (h.unhandled[0] && h.unhandled[0].message));
      if (expected) {
        assert.ok(h.errors.some((e) => expected.test(e)), "expected an error mentioning the cause, got: " + JSON.stringify(h.errors));
      }
    } finally {
      await h.dispose();
    }
  });
}

test("a failing action passes the msg to node.error, so that a Catch node receives it", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    const msg = { action: "readfile", topic: "foo", payload: "original" };
    h.send(msg);
    await settle();
    assert.equal(h.unhandled.length, 0);
    assert.ok(h.errors.some((e) => /read_file failed/.test(e)), "got: " + JSON.stringify(h.errors));
    assert.ok(h.errorMsgs.some((m) => m && m.topic === "foo" && m.payload === "original"), "node.error got no msg");
  } finally {
    await h.dispose();
  }
});
