// Datatype "Auto" of a write: the client reads the datatype of the variable from the server.
const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle, DataType } = require("./helpers/clientHarness");

const INT16 = "ns=4;s=PLC_PRG.iInt";
const BOOL = "ns=4;s=PLC_PRG.bBool";

// the errors that the node sent on output 2: { error, endpoint, status }
const outputError = (h) => h.sent.flat().filter((m) => m && typeof m.error === "string").map((m) => m.error);

async function withClient(nodes, fn) {
  const h = createClientNode();
  Object.assign(h.state.nodes, nodes);
  try {
    await h.connect();
    await fn(h);
  } finally {
    await h.dispose();
  }
}

test("a write with datatype Auto uses the datatype of the variable", async () => {
  await withClient({ [INT16]: { dataType: DataType.Int16 } }, async (h) => {
    h.send({ action: "write", topic: INT16 + ";datatype=Auto", payload: "7" });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 1);
    assert.equal(h.log.write[0].value.value.dataType, DataType.Int16);
    assert.equal(h.log.write[0].value.value.value, 7);
    assert.deepEqual(h.log.convert, [["Int16", "7"]], "the payload is converted for the detected datatype");
  });
});

test("Auto also works as msg.datatype, in any letter case", async () => {
  await withClient({ [BOOL]: { dataType: DataType.Boolean } }, async (h) => {
    h.send({ action: "write", topic: BOOL, datatype: "auto", payload: "false" });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 1);
    assert.equal(h.log.write[0].value.value.dataType, DataType.Boolean);
    assert.equal(h.log.write[0].value.value.value, false);
  });
});

test("the detected datatype is remembered per variable", async () => {
  await withClient({ [INT16]: { dataType: DataType.Int16 } }, async (h) => {
    h.send({ action: "write", topic: INT16 + ";datatype=Auto", payload: "1" });
    await settle();
    h.send({ action: "write", topic: INT16 + ";datatype=Auto", payload: "2" });
    await settle();
    assert.equal(h.log.write.length, 2);
    assert.equal(h.log.detect.length, 1, "the server is asked once");
  });
});

test("the datatype is detected again after a write that fails", async () => {
  await withClient({ [INT16]: { dataType: DataType.Int16 } }, async (h) => {
    h.state.writeStatus = { isGoodish: () => false, description: "BadTypeMismatch", toString: () => "BadTypeMismatch" };
    h.send({ action: "write", topic: INT16 + ";datatype=Auto", payload: "1" });
    await settle();
    h.state.writeStatus = null;
    h.send({ action: "write", topic: INT16 + ";datatype=Auto", payload: "2" });
    await settle();
    assert.equal(h.log.detect.length, 2, "the datatype may have changed on the server");
  });
});

test("an explicit datatype does not ask the server", async () => {
  await withClient({ [INT16]: { dataType: DataType.Int16 } }, async (h) => {
    h.send({ action: "write", topic: INT16 + ";datatype=Int16", payload: 5 });
    await settle();
    assert.equal(h.log.write.length, 1);
    assert.equal(h.log.detect.length, 0);
    assert.equal(h.log.read.filter((r) => r.attributeId === 15).length, 0);
  });
});

test("Auto on a 64-bit variable (for example a TIME in milliseconds) takes a single number", async () => {
  const TIME = "ns=4;s=PLC_PRG.delay";
  await withClient({ [TIME]: { dataType: DataType.Int64 } }, async (h) => {
    // number, text and text with spaces, a negative number and values that need more than 32 bits: [high, low]
    const cases = [[5000, [0, 5000]], ["5000", [0, 5000]], [" 5000 ", [0, 5000]], [-42, [4294967295, 4294967254]],
      ["5000000000", [1, 705032704]], [-4294967297, [4294967294, 4294967295]], ["9223372036854775807", [2147483647, 4294967295]],
      ["-9223372036854775808", [2147483648, 0]]];
    for (const [payload] of cases) {
      h.send({ action: "write", topic: TIME + ";datatype=Auto", payload });
      await settle();
    }
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => [w.value.value.dataType, w.value.value.value]), cases.map(([, expected]) => [DataType.Int64, expected]));
    assert.equal(h.log.convert.length, 0, "a single number is not split into high and low");
  });
});

test("Auto on a 64-bit variable reports a value out of range and writes nothing", async () => {
  const LONG = "ns=4;s=PLC_PRG.longInt";
  const ULONG = "ns=4;s=PLC_PRG.ulong";
  await withClient({ [LONG]: { dataType: DataType.Int64 }, [ULONG]: { dataType: DataType.UInt64 } }, async (h) => {
    h.send({ action: "write", topic: LONG + ";datatype=Auto", payload: "9223372036854775808" });
    h.send({ action: "write", topic: ULONG + ";datatype=Auto", payload: -1 });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.equal(h.errors.filter((e) => /out of range for (Int64|UInt64)/.test(e)).length, 2, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(outputError(h).sort(), ["value -1 is out of range for UInt64", "value 9223372036854775808 is out of range for Int64"], "output 2: " + JSON.stringify(outputError(h)));
  });
});

test("Auto on a 64-bit variable still accepts \"high,low\"", async () => {
  const TIME = "ns=4;s=PLC_PRG.delay";
  await withClient({ [TIME]: { dataType: DataType.Int64 } }, async (h) => {
    h.send({ action: "write", topic: TIME + ";datatype=Auto", payload: "0,5000" });
    await settle();
    assert.deepEqual(h.log.convert, [["Int64", "0,5000"]]);
  });
});

const failures = [
  ["a datatype that cannot be written", { "ns=4;s=node": { dataType: DataType.NodeId } }, "ns=4;s=node", /NodeId cannot be used with Auto/],
  ["a variable that does not exist", {}, "ns=4;s=missing", /BadNodeIdUnknown/],
];
for (const [name, nodes, nodeId, expected] of failures) {
  test(`Auto on ${name} is reported and nothing is written`, async () => {
    await withClient(nodes, async (h) => {
      h.send({ action: "write", topic: nodeId + ";datatype=Auto", payload: "1" });
      await settle();
      assert.equal(h.log.write.length, 0);
      assert.ok(h.errors.some((e) => /Cannot detect the datatype/.test(e) && expected.test(e)), "errors: " + JSON.stringify(h.errors));
      // output 2 carries the reason too, so that it can be used without a catch node
      assert.ok(outputError(h).some((e) => /^cannot detect datatype: /.test(e) && expected.test(e)), "output 2: " + JSON.stringify(outputError(h)));
      assert.equal(h.unhandled.length, 0);
    });
  });
}
