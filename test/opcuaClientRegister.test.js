const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("register with a null payload does not fail", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    h.send({ action: "register", topic: "ns=0;i=1", payload: null });
    await settle();
    assert.equal(h.unhandled.length, 0);
    assert.equal(h.log.register.length, 0, "nothing to register");
  } finally {
    await h.dispose();
  }
});

test("unregister unregisters the nodes", async () => {
  const h = createClientNode();
  try {
    await h.connect();
    h.send({ action: "unregister", topic: "ns=0;i=1", payload: ["ns=2;s=a"] });
    await settle();
    assert.deepEqual(h.log.unregister, [["ns=2;s=a"]]);
    assert.equal(h.log.register.length, 0, "unregister must not register");
  } finally {
    await h.dispose();
  }
});
