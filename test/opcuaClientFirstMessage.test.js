// The msg that starts a subscription must be handled once the subscription has started.

const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("the first monitor msg monitors its item once the subscription has started", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    h.send({ action: "monitor", topic: "ns=2;s=x", interval: 500 });
    await settle();
    assert.equal(h.subscriptions.length, 1, "a subscription must be created");
    h.subscriptions[0].emit("started");
    await settle();
    assert.equal(h.log.monitorItems.length, 1, "the msg that started the subscription must not be dropped");
    assert.equal(h.log.monitorItems[0][0].nodeId, "ns=2;s=x");
    assert.equal(h.unhandled.length, 0);
  } finally {
    await h.dispose();
  }
});

test("the first events msg monitors its event item once the subscription has started", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    h.send({ action: "events", topic: "ns=0;i=2253", eventTypeIds: "ns=0;i=2041", payload: 1000 });
    await settle();
    assert.equal(h.subscriptions.length, 1, "a subscription must be created");
    h.subscriptions[0].emit("started");
    await settle();
    assert.equal(h.monitoredItems.length, 1, "the msg that started the subscription must not be dropped");
    assert.equal(h.unhandled.length, 0);
  } finally {
    await h.dispose();
  }
});
