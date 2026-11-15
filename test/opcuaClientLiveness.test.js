const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle } = require("./helpers/clientHarness");

test("the liveness watchdog reads the server state of the server", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const h = createClientNode();
  try {
    await h.connect();
    t.mock.timers.tick(15000);
    await settle();
    const liveness = h.log.read.find((arg) => arg && (arg.nodeId === "ns=0;i=2256" || arg.nodeIdId === "ns=0;i=2256"));
    assert.ok(liveness, "the watchdog must read ns=0;i=2256");
    assert.equal(liveness.nodeId, "ns=0;i=2256", "the property must be called nodeId");
    assert.equal(liveness.attributeId, 13, "the value attribute must be read");
  } finally {
    await h.dispose();
  }
});

test("the liveness watchdog forces a reconnect after two failed reads", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const h = createClientNode();
  try {
    await h.connect();
    h.state.readFails = true;
    t.mock.timers.tick(15000);
    await settle();
    assert.ok(!h.statuses.some((s) => /reconnect/.test(String(s.text))), "one failed read is not enough");
    t.mock.timers.tick(15000);
    await settle(10);
    assert.ok(h.statuses.some((s) => /reconnect/.test(String(s.text))), "statuses: " + JSON.stringify(h.statuses.map((s) => s.text)));
  } finally {
    await h.dispose();
  }
});
