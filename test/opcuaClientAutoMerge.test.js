// Datatype "Auto": a structure keeps the fields that are not given, multi-dimensional arrays, 64-bit/DateTime/LocalizedText arrays,
// and a session that is closed or replaced while the write is prepared.
const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle, DataType } = require("./helpers/clientHarness");

const outputError = (h) => h.sent.flat().filter((m) => m && typeof m.error === "string").map((m) => m.error);
const variant = (h, i = 0) => h.log.write[i].value.value;

async function withClient(nodes, fn, { structs = {}, values = {} } = {}) {
  const h = createClientNode();
  Object.assign(h.state.nodes, nodes);
  Object.assign(h.state.structs, structs);
  Object.assign(h.state.values, values);
  try {
    await h.connect();
    await fn(h);
  } finally {
    await h.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// structures: the fields that are not given keep their current value
// ---------------------------------------------------------------------------------------------

const STRUCT = "ns=4;s=PLC_PRG.stData";
const TYPE = "ns=4;s=|type|PLC.Application.ST_Test";
const DEFAULTS = { [TYPE]: { iVal: 0, rVal: 0, bVal: false, sName: "" } };
const NOW = { iVal: 5, rVal: 1.5, bVal: true, sName: "abc" };
const structure = { [STRUCT]: { dataType: DataType.ExtensionObject, typeId: TYPE } };

test("Auto keeps the fields of a structure that are not given: the current value is the base", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 99 } });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(variant(h).value, { iVal: 99, rVal: 1.5, bVal: true, sName: "abc" });
    assert.ok(h.log.read.some((r) => r.nodeId === STRUCT && r.attributeId === 13), "the current value is read first");
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

test("Auto writes only what is given and still writes the whole structure in one write", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { sName: "x", bVal: false } });
    await settle();
    assert.equal(h.log.write.length, 1);
    assert.deepEqual(variant(h).value, { iVal: 5, rVal: 1.5, bVal: false, sName: "x" });
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

test("Auto does not write a value that it cannot base on the server: a failing read is reported", async () => {
  await withClient(structure, async (h) => {
    h.state.valueStatus = "BadUserAccessDenied";
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 1 } });
    await settle();
    assert.equal(h.log.write.length, 0, "no default values are written for the fields that are not given");
    assert.deepEqual(outputError(h), ["cannot read the current value to keep the fields that are not given (BadUserAccessDenied); give every field, or select the datatype yourself"]);
  }, { structs: DEFAULTS });
});

const OUTER = "ns=4;s=PLC_PRG.stOuter";
const OUTER_TYPE = "ns=4;s=|type|PLC.Application.ST_Outer";
const outerNow = { mode: 2, one: { iVal: 11, rVal: 1, sName: "a" }, many: [{ iVal: 12, rVal: 2, sName: "b" }, { iVal: 13, rVal: 3, sName: "c" }] };
const nested = { [OUTER]: { dataType: DataType.ExtensionObject, typeId: OUTER_TYPE } };
const nestedStructs = { [OUTER_TYPE]: { mode: 0, one: { iVal: 0, rVal: 0, sName: "" }, many: [] } };

test("Auto merges a nested structure and the elements of an array in a structure", async () => {
  await withClient(nested, async (h) => {
    h.send({ action: "write", topic: OUTER + ";datatype=Auto", payload: { one: { iVal: 77 }, many: [{ rVal: 9 }, { sName: "z" }] } });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(variant(h).value, {
      mode: 2, one: { iVal: 77, rVal: 1, sName: "a" }, many: [{ iVal: 12, rVal: 9, sName: "b" }, { iVal: 13, rVal: 3, sName: "z" }],
    });
  }, { structs: nestedStructs, values: { [OUTER]: outerNow } });
});

test("Auto names a field that does not exist inside a nested structure, with the place", async () => {
  await withClient(nested, async (h) => {
    h.send({ action: "write", topic: OUTER + ";datatype=Auto", payload: { one: { IVal: 77 } } });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h), ["the payload.one: unknown field IVal (did you mean iVal?); the fields are iVal, rVal, sName"]);
  }, { structs: nestedStructs, values: { [OUTER]: outerNow } });
});

test("Auto refuses field names that would change the prototype of an object", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: '{"iVal": 1}' });
    await settle();
    assert.equal(h.log.write.length, 1);
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
  await withClient(nested, async (h) => {
    h.send({ action: "write", topic: OUTER + ";datatype=Auto", payload: '{"one": {"__proto__": {"polluted": true}}}' });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.equal(({}).polluted, undefined);
    assert.equal(outputError(h).length, 1, "output 2: " + JSON.stringify(outputError(h)));
  }, { structs: nestedStructs, values: { [OUTER]: outerNow } });
});

test("Auto merges every element of an array of structures with the element that is on the server", async () => {
  const LIST = "ns=4;s=PLC_PRG.aStData";
  const now = [NOW, { iVal: 6, rVal: 2.5, bVal: false, sName: "def" }];
  await withClient({ [LIST]: { dataType: DataType.ExtensionObject, typeId: TYPE, valueRank: 1 } }, async (h) => {
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 1 }, { sName: "b" }, { rVal: 4 }] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(variant(h).value, [
      { iVal: 1, rVal: 1.5, bVal: true, sName: "abc" },
      { iVal: 6, rVal: 2.5, bVal: false, sName: "b" },
      { iVal: 0, rVal: 4, bVal: false, sName: "" }, // there is no element 2 on the server yet: the defaults of the datatype
    ]);
  }, { structs: DEFAULTS, values: { [LIST]: now } });
});

test("Auto reads the same part of the array that a range writes", async () => {
  const LIST = "ns=4;s=PLC_PRG.aStData";
  await withClient({ [LIST]: { dataType: DataType.ExtensionObject, typeId: TYPE, valueRank: 1 } }, async (h) => {
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 1 }], range: "1" });
    await settle();
    assert.equal(h.log.read.filter((r) => r.attributeId === 13)[0].indexRange, "1");
  }, { structs: DEFAULTS, values: { [LIST]: [NOW] } });
});

// ---------------------------------------------------------------------------------------------
// multi-dimensional arrays
// ---------------------------------------------------------------------------------------------

const MATRIX = "ns=4;s=PLC_PRG.aMatrix";

test("Auto writes a multi-dimensional array from nested arrays, with the number of elements per dimension", async () => {
  await withClient({ [MATRIX]: { dataType: DataType.Int16, valueRank: 2, arrayDimensions: [2, 3] } }, async (h) => {
    h.send({ action: "write", topic: MATRIX + ";datatype=Auto", payload: [[1, 2, 3], [4, 5, 6]] });
    h.send({ action: "write", topic: MATRIX + ";datatype=Auto", payload: " [[7,8,9],[10,11,12]] " });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([variant(h, 0).dataType, variant(h, 0).arrayType, variant(h, 0).dimensions, Array.from(variant(h, 0).value)], [DataType.Int16, 2, [2, 3], [1, 2, 3, 4, 5, 6]]);
    assert.deepEqual([variant(h, 1).dimensions, Array.from(variant(h, 1).value)], [[2, 3], [7, 8, 9, 10, 11, 12]]);
  });
});

test("Auto writes a multi-dimensional array of strings without ArrayDimensions, and one with three dimensions", async () => {
  await withClient({
    "ns=4;s=names": { dataType: DataType.String, valueRank: 2 }, "ns=4;s=cube": { dataType: DataType.Double, valueRank: 3 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=names;datatype=Auto", payload: [["a", "b"], ["c", "d"], ["e", "f"]] });
    h.send({ action: "write", topic: "ns=4;s=cube;datatype=Auto", payload: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([variant(h, 0).dimensions, variant(h, 0).value], [[3, 2], ["a", "b", "c", "d", "e", "f"]]);
    assert.deepEqual([variant(h, 1).dimensions, Array.from(variant(h, 1).value)], [[2, 2, 2], [1, 2, 3, 4, 5, 6, 7, 8]]);
  });
});

test("Auto follows the payload for a variable of any rank (ValueRank -2)", async () => {
  await withClient({ "ns=4;s=any": { dataType: DataType.Int32, valueRank: -2 } }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=any;datatype=Auto", payload: [[1, 2], [3, 4]] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([variant(h).arrayType, variant(h).dimensions], [2, [2, 2]]);
  });
});

const matrixFailures = [
  ["a payload that is not rectangular", [[1, 2, 3], [4, 5]], /rectangular array: every part of dimension 1 needs 2 elements|rectangular array: every part of dimension 2 needs 3 elements/],
  ["a payload with the wrong number of dimensions", [1, 2, 3], /must be nested arrays with 2 dimensions/],
  ["a payload with too many dimensions", [[[1], [2]], [[3], [4]]], /more than 2 dimensions/],
  ["a size that does not match the variable", [[1, 2], [3, 4]], /the variable has 3 elements in dimension 2, the payload has 2/],
  ["an element that does not fit", [[1, 2, 99999], [4, 5, 6]], /element 2 \(99999\) is not a valid Int16/],
];
for (const [name, payload, expected] of matrixFailures) {
  test(`Auto reports ${name} for a multi-dimensional array and writes nothing`, async () => {
    await withClient({ [MATRIX]: { dataType: DataType.Int16, valueRank: 2, arrayDimensions: [2, 3] } }, async (h) => {
      h.send({ action: "write", topic: MATRIX + ";datatype=Auto", payload });
      await settle();
      assert.equal(h.log.write.length, 0);
      assert.ok(outputError(h).some((e) => expected.test(e)), "output 2: " + JSON.stringify(outputError(h)));
    });
  });
}

test("Auto reports a multi-dimensional array of structures", async () => {
  await withClient({ "ns=4;s=grid": { dataType: DataType.ExtensionObject, typeId: TYPE, valueRank: 2 } }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=grid;datatype=Auto", payload: [[{ iVal: 1 }]] });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h), ["multi-dimensional arrays of structures are not supported"]);
  }, { structs: DEFAULTS });
});

// ---------------------------------------------------------------------------------------------
// arrays of Int64, UInt64, DateTime and LocalizedText
// ---------------------------------------------------------------------------------------------

test("Auto writes arrays of Int64 and UInt64 as pairs of 32 bits, also above 2^53", async () => {
  await withClient({
    "ns=4;s=longs": { dataType: DataType.Int64, valueRank: 1 }, "ns=4;s=ulongs": { dataType: DataType.UInt64, valueRank: 1 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=longs;datatype=Auto", payload: [1, "-2", "9223372036854775807"] });
    h.send({ action: "write", topic: "ns=4;s=ulongs;datatype=Auto", payload: "0, 5000, 18446744073709551615" });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([variant(h, 0).dataType, variant(h, 0).arrayType, variant(h, 0).value], [DataType.Int64, 1, [[0, 1], [4294967295, 4294967294], [2147483647, 4294967295]]]);
    assert.deepEqual([variant(h, 1).dataType, variant(h, 1).value], [DataType.UInt64, [[0, 0], [0, 5000], [4294967295, 4294967295]]]);
  });
});

test("Auto reports an element of an Int64 or UInt64 array that is out of range or not a number", async () => {
  await withClient({
    "ns=4;s=longs": { dataType: DataType.Int64, valueRank: 1 }, "ns=4;s=ulongs": { dataType: DataType.UInt64, valueRank: 1 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=longs;datatype=Auto", payload: [1, "9223372036854775808"] });
    h.send({ action: "write", topic: "ns=4;s=ulongs;datatype=Auto", payload: [1, -1] });
    h.send({ action: "write", topic: "ns=4;s=ulongs;datatype=Auto", payload: [1, "x"] });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h).sort(), [
      "element 1: value -1 is out of range for UInt64", "element 1: value 9223372036854775808 is out of range for Int64", "element 1: value x is not a number",
    ]);
  });
});

test("Auto writes arrays of DateTime and LocalizedText", async () => {
  await withClient({
    "ns=4;s=dates": { dataType: DataType.DateTime, valueRank: 1 }, "ns=4;s=texts": { dataType: DataType.LocalizedText, valueRank: 1 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=dates;datatype=Auto", payload: ["2026-12-30T10:00:00Z", 0, new Date(5000)] });
    h.send({ action: "write", topic: "ns=4;s=texts;datatype=Auto", payload: ["one", { text: "twee", locale: "nl" }] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(variant(h, 0).value.map((d) => d.getTime()), [Date.parse("2026-12-30T10:00:00Z"), 0, 5000]);
    assert.deepEqual(variant(h, 1).value.map((t) => [t.locale, t.text]), [["en", "one"], ["nl", "twee"]]);
  });
});

test("Auto reports a date and a text that cannot be converted", async () => {
  await withClient({
    "ns=4;s=dates": { dataType: DataType.DateTime, valueRank: 1 }, "ns=4;s=texts": { dataType: DataType.LocalizedText, valueRank: 1 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=dates;datatype=Auto", payload: ["no date"] });
    h.send({ action: "write", topic: "ns=4;s=texts;datatype=Auto", payload: [5] });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h).sort(), ["element 0 (no date) is not a date", "element 0 is not a text or an object with a text"]);
  });
});

// ---------------------------------------------------------------------------------------------
// the session is closed or replaced while the write is prepared
// ---------------------------------------------------------------------------------------------

test("Auto does not write when the session is replaced while the datatype is detected", async () => {
  await withClient(structure, async (h) => {
    const old = h.node.session;
    const detect = old.getBuiltInDataType;
    old.getBuiltInDataType = async function (nodeid) { const result = await detect.call(old, nodeid); h.node.session = { ...old }; return result; };
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 1 } });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.ok(h.errors.some((e) => /the session was closed or replaced/.test(e)), "errors: " + JSON.stringify(h.errors));
    assert.equal(h.unhandled.length, 0);
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

test("Auto does not write when the session is replaced while the current value is read", async () => {
  await withClient(structure, async (h) => {
    const old = h.node.session;
    const read = old.read;
    old.read = async function (arg) { const result = await read.call(old, arg); if (arg.attributeId === 13) h.node.session = { ...old }; return result; };
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 1 } });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.ok(h.errors.some((e) => /Cannot write to .*the session was closed or replaced while the datatype was detected; send the message again/.test(e)), "errors: " + JSON.stringify(h.errors));
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

// ---------------------------------------------------------------------------------------------
// writes to the same variable wait for each other
// ---------------------------------------------------------------------------------------------

test("Auto writes to the same structure one after the other, so that none of the fields is lost", async () => {
  await withClient(structure, async (h) => {
    h.state.writeUpdatesValues = true;
    h.state.writeLatency = 5;
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 10 } });
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { rVal: 20.5 } });
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { sName: "two" } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 3);
    assert.deepEqual(h.state.values[STRUCT], { iVal: 10, rVal: 20.5, bVal: true, sName: "two" });
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

test("Auto does not wait with a write to another variable, and a refused write does not block the next one", async () => {
  const other = "ns=4;s=PLC_PRG.other";
  await withClient({ ...structure, [other]: { dataType: DataType.ExtensionObject, typeId: TYPE } }, async (h) => {
    h.state.writeUpdatesValues = true;
    h.state.writeLatency = 40;
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 1 } });
    h.send({ action: "write", topic: other + ";datatype=Auto", payload: { iVal: 2 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(h.log.write.length, 2, "both writes are sent before the first one is answered");
    await new Promise((resolve) => setTimeout(resolve, 100));
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { IVal: 1 } }); // refused: unknown field
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 3 } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(h.log.write.length, 3);
    assert.equal(h.state.values[STRUCT].iVal, 3);
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW, [other]: NOW } });
});

test("a write with an explicit datatype is not delayed by a write with Auto to the same variable", async () => {
  await withClient({ "ns=4;s=value": { dataType: DataType.Int16 } }, async (h) => {
    h.state.writeLatency = 40;
    h.send({ action: "write", topic: "ns=4;s=value;datatype=Auto", payload: "1" });
    h.send({ action: "write", topic: "ns=4;s=value", datatype: "Int16", payload: "2" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(h.log.write.length, 2);
  });
});

// ---------------------------------------------------------------------------------------------
// a range, and the number of dimensions of a variable that does not fix it
// ---------------------------------------------------------------------------------------------

test("Auto writes a part of an array of structures (a range) when the structures cannot be shown", async () => {
  const LIST = "ns=4;s=PLC_PRG.aStData";
  await withClient({ [LIST]: { dataType: DataType.ExtensionObject, typeId: TYPE, valueRank: 1, arrayDimensions: [2] } }, async (h) => {
    h.state.unprintable = true; // like a cloned DynamicExtensionObject
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 77 }], range: "1" });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 1);
    assert.equal(h.log.write[0].indexRange.text, "1");
    assert.deepEqual(variant(h).value.map((e) => ({ ...e })), [{ iVal: 77, rVal: 2.5, bVal: false, sName: "def" }]);
    assert.equal(h.log.read.filter((r) => r.attributeId === 13)[0].indexRange, "1");
  }, { structs: DEFAULTS, values: { [LIST]: [{ iVal: 6, rVal: 2.5, bVal: false, sName: "def" }] } });
});

test("Auto takes the number of dimensions from the payload for ValueRank 0, -2 and -3", async () => {
  await withClient({
    "ns=4;s=one": { dataType: DataType.Int32, valueRank: 0 }, "ns=4;s=any": { dataType: DataType.Int32, valueRank: -2 }, "ns=4;s=either": { dataType: DataType.Int32, valueRank: -3 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=one;datatype=Auto", payload: [[1, 2], [3, 4]] });
    h.send({ action: "write", topic: "ns=4;s=any;datatype=Auto", payload: [[[1], [2]], [[3], [4]], [[5], [6]]] });
    h.send({ action: "write", topic: "ns=4;s=either;datatype=Auto", payload: [1, 2, 3] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    const byNode = Object.fromEntries(h.log.write.map((w) => [w.nodeId, [w.value.value.arrayType, w.value.value.dimensions]]));
    assert.deepEqual(byNode, { "ns=4;s=one": [2, [2, 2]], "ns=4;s=any": [2, [3, 2, 1]], "ns=4;s=either": [1, undefined] });
  });
});

// ---------------------------------------------------------------------------------------------
// writemultiple
// ---------------------------------------------------------------------------------------------

test("writemultiple with Auto detects the datatype of every item", async () => {
  await withClient({
    "ns=4;s=count": { dataType: DataType.Int16 }, "ns=4;s=name": { dataType: DataType.String }, "ns=4;s=big": { dataType: DataType.Int64 },
  }, async (h) => {
    h.send({ action: "writemultiple", topic: "ns=4;s=count", datatype: "Auto", payload: "7" });
    h.send({ action: "writemultiple", topic: "ns=4;s=name", datatype: "Auto", payload: "abc" });
    h.send({ action: "writemultiple", topic: "ns=4;s=big", datatype: "Auto", payload: 5000 });
    await settle();
    h.send({ action: "writemultiple", topic: "writemultiple" });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 1);
    const items = h.log.write[0];
    assert.deepEqual(items.map((i) => i.nodeId), ["ns=4;s=count", "ns=4;s=name", "ns=4;s=big"]);
    assert.deepEqual(items.map((i) => i.value.value.dataType), [DataType.Int16, DataType.String, DataType.Int64]);
    assert.deepEqual([items[0].value.value.value, items[1].value.value.value, items[2].value.value.value], [7, "abc", [0, 5000]]);
  });
});

test("writemultiple with Auto reports a structure and stores nothing", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "writemultiple", topic: STRUCT, datatype: "Auto", payload: { iVal: 1 } });
    await settle();
    h.send({ action: "writemultiple", topic: "writemultiple" });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.ok(outputError(h).includes("a structure cannot be written with writemultiple; use the write action"), "output 2: " + JSON.stringify(outputError(h)));
  }, { structs: DEFAULTS });
});

test("writemultiple with Auto reports a variable that cannot be detected and stores nothing", async () => {
  await withClient({}, async (h) => {
    h.send({ action: "writemultiple", topic: "ns=4;s=missing", datatype: "Auto", payload: 1 });
    await settle();
    h.send({ action: "writemultiple", topic: "writemultiple" });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.ok(outputError(h).some((e) => /BadNodeIdUnknown/.test(e)), "output 2: " + JSON.stringify(outputError(h)));
  });
});

test("writemultiple with a list of items for an item does not accept Auto", async () => {
  await withClient({}, async (h) => {
    h.send({ action: "writemultiple", topic: "ns=4;s=count", datatype: "Auto", payload: [{ nodeId: "ns=4;s=count", value: 1 }] });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.ok(h.errors.some((e) => /datatype Auto cannot be used when the payload is an array of items/.test(e)), "errors: " + JSON.stringify(h.errors));
  });
});

test("Auto treats a variable without a ValueRank as a value or an array, depending on the payload", async () => {
  await withClient({ "ns=4;s=odd": { dataType: DataType.Int16, valueRank: null } }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=odd;datatype=Auto", payload: "7" });
    h.send({ action: "write", topic: "ns=4;s=odd;datatype=Auto", payload: [7, 8] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => [w.value.value.arrayType, w.value.value.value]), [[undefined, 7], [1, [7, 8]]]);
  });
});

test("Auto says which kind of problem it is when a field of a structure has the wrong type", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: "abc" } });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h), ['value {"iVal":"abc","rVal":1.5,"bVal":true,"sName":"abc"} cannot be encoded: a field does not fit its datatype']);
  }, { structs: DEFAULTS, values: { [STRUCT]: NOW } });
});

// ---------------------------------------------------------------------------------------------
// size
// ---------------------------------------------------------------------------------------------

test("Auto converts a large array and a large multi-dimensional array in a reasonable time", async () => {
  await withClient({
    "ns=4;s=big": { dataType: DataType.Int32, valueRank: 1 }, "ns=4;s=grid": { dataType: DataType.Double, valueRank: 2, arrayDimensions: [500, 400] },
  }, async (h) => {
    const array = Array.from({ length: 200000 }, (_, i) => i - 100000);
    const grid = Array.from({ length: 500 }, (_, r) => Array.from({ length: 400 }, (_, c) => r * 0.5 + c));
    const t0 = Date.now();
    h.send({ action: "write", topic: "ns=4;s=big;datatype=Auto", payload: array });
    h.send({ action: "write", topic: "ns=4;s=grid;datatype=Auto", payload: grid });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const elapsed = Date.now() - t0;
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors.map((e) => e.slice(0, 120))));
    assert.equal(h.log.write.length, 2);
    const byNode = Object.fromEntries(h.log.write.map((w) => [w.nodeId, w.value.value]));
    assert.equal(byNode["ns=4;s=big"].value.length, 200000);
    assert.deepEqual([byNode["ns=4;s=grid"].dimensions, byNode["ns=4;s=grid"].value.length, byNode["ns=4;s=grid"].value[401]], [[500, 400], 200000, 1.5]);
    assert.ok(elapsed < 3000, "took " + elapsed + " ms");
  });
});

test("Auto writes a number or a Boolean to a text variable as its text, and still refuses an object", async () => {
  await withClient({ "ns=4;s=name": { dataType: DataType.String }, "ns=4;s=label": { dataType: DataType.LocalizedText } }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=name;datatype=Auto", payload: 5 });
    h.send({ action: "write", topic: "ns=4;s=name;datatype=Auto", payload: false });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => w.value.value.value), ["5", "false"]);
    h.send({ action: "write", topic: "ns=4;s=name;datatype=Auto", payload: { a: 1 } });
    await settle();
    assert.equal(h.log.write.length, 2);
    assert.equal(h.errors.length, 1);
  });
});

test("Auto writes a single 64-bit number exactly, also above 2^53 and at the limits", async () => {
  await withClient({ "ns=4;s=big": { dataType: DataType.UInt64 }, "ns=4;s=long": { dataType: DataType.Int64 } }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=big;datatype=Auto", payload: "18446744073709551615" });
    h.send({ action: "write", topic: "ns=4;s=big;datatype=Auto", payload: "9007199254740993" });
    h.send({ action: "write", topic: "ns=4;s=long;datatype=Auto", payload: "-9223372036854775808" });
    h.send({ action: "write", topic: "ns=4;s=long;datatype=Auto", payload: -5 });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    const written = h.log.write.map((w) => w.nodeId + " " + w.value.value.dataType + " " + w.value.value.value.join(",")).sort();
    assert.deepEqual(written, [
      "ns=4;s=big " + DataType.UInt64 + " 2097152,1", "ns=4;s=big " + DataType.UInt64 + " 4294967295,4294967295",
      "ns=4;s=long " + DataType.Int64 + " 2147483648,0", "ns=4;s=long " + DataType.Int64 + " 4294967295,4294967291",
    ]);
  });
});
