const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("a subscription still delivers values when the triggering msg has a circular reference", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    const msg = { action: "subscribe", topic: "ns=2;s=x" };
    msg.req = { res: msg }; // like the msg of an http in node
    h.send(msg);
    await settle();
    assert.equal(h.subscriptions.length, 1, "a subscription must be created");
    h.subscriptions[0].emit("started");
    await settle();
    assert.equal(h.monitoredItems.length, 1, "an item must be monitored");
    let thrown;
    try {
      h.monitoredItems[0].emit("changed", {
        statusCode: { isGoodish: () => true, toString: () => "Good" },
        serverTimestamp: new Date(), sourceTimestamp: new Date(), serverPicoseconds: 0, sourcePicoseconds: 0,
        value: { value: 42 },
      });
    } catch (e) { thrown = e; }
    assert.equal(thrown, undefined, "the change handler must not throw: " + (thrown && thrown.message));
    const delivered = h.sent.flat().find((m) => m && m.payload === 42);
    assert.ok(delivered, "the value must be delivered");
    assert.deepEqual(h.cloned, [msg], "the msg must be cloned with RED.util.cloneMessage");
    assert.equal(delivered.req, msg.req, "req must be passed on as it is (an http response node needs the original res)");
  } finally {
    await h.dispose();
  }
});
