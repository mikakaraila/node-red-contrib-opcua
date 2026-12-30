const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("browse does not create an extra OPC UA client", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    const before = h.log.clientsCreated;
    h.send({ action: "browse", topic: "ns=0;i=85" });
    await settle();
    assert.equal(h.log.browse.length, 1);
    assert.equal(h.log.clientsCreated, before, "browse must use the session of the node");
  } finally {
    await h.dispose();
  }
});
