// Datatype "Auto" of a write for arrays and structures (ExtensionObject).
const assert = require("node:assert/strict");
const test = require("node:test");

const { createClientNode, settle, DataType } = require("./helpers/clientHarness");

// the errors that the node sent on output 2: { error, endpoint, status }
const outputError = (h) => h.sent.flat().filter((m) => m && typeof m.error === "string").map((m) => m.error);
const writtenVariant = (h, i = 0) => h.log.write[i].value.value;

async function withClient(nodes, fn, structs = {}) {
  const h = createClientNode();
  Object.assign(h.state.nodes, nodes);
  Object.assign(h.state.structs, structs);
  try {
    await h.connect();
    await fn(h);
  } finally {
    await h.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// arrays
// ---------------------------------------------------------------------------------------------

const ARRAY = "ns=4;s=PLC_PRG.aInt";

test("Auto writes an array of the detected type from a JavaScript array", async () => {
  await withClient({ [ARRAY]: { dataType: DataType.Int16, valueRank: 1, arrayDimensions: [3] } }, async (h) => {
    h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload: [1, 2, 3] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([writtenVariant(h).dataType, writtenVariant(h).value, writtenVariant(h).arrayType], [DataType.Int16, [1, 2, 3], 1]);
  });
});

test("Auto writes an array from text: 1,2,3 as in the OpcUa-Item node, or [1,2,3]", async () => {
  await withClient({ [ARRAY]: { dataType: DataType.Int16, valueRank: 1 } }, async (h) => {
    h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload: "1, 2,3" });
    h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload: " [4,5] " });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => w.value.value.value), [[1, 2, 3], [4, 5]]);
  });
});

test("Auto writes arrays of Boolean, Float and String", async () => {
  await withClient({
    "ns=4;s=bools": { dataType: DataType.Boolean, valueRank: 1 }, "ns=4;s=reals": { dataType: DataType.Float, valueRank: 1 },
    "ns=4;s=names": { dataType: DataType.String, valueRank: 1 },
  }, async (h) => {
    h.send({ action: "write", topic: "ns=4;s=bools;datatype=Auto", payload: "true,0,1,false" });
    h.send({ action: "write", topic: "ns=4;s=reals;datatype=Auto", payload: "1.5, -2.25" });
    h.send({ action: "write", topic: "ns=4;s=names;datatype=Auto", payload: '["a","b,c"]' });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => w.value.value.value), [[true, false, true, false], [1.5, -2.25], ["a", "b,c"]]);
  });
});

test("Auto checks the number of elements of an array, unless a range is given", async () => {
  await withClient({ [ARRAY]: { dataType: DataType.Int16, valueRank: 1, arrayDimensions: [5] } }, async (h) => {
    h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload: [1, 2, 3] });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.deepEqual(outputError(h), ["the variable is an array of 5 elements, the payload has 3"]);
    h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload: [1, 2, 3], range: "0:2" });
    await settle();
    assert.equal(h.log.write.length, 1, "with a range a part of the array may be written");
  });
});

const badElements = [
  ["a text that is not a number", "Int16", "1,abc", "element 1 (abc) is not a number"],
  ["a value outside the range of the type", "Int16", [1, 40000], "element 1 (40000) is not a valid Int16 (-32768 to 32767)"],
  ["a fraction for an integer type", "Byte", [1.5], "element 0 (1.5) is not a valid Byte (0 to 255)"],
  ["a Boolean that is not true or false", "Boolean", "true,maybe", "element 1 (maybe) is not a Boolean"],
  ["text that is not valid JSON", "Int16", "[1,2", "the payload is not valid JSON"],
];
for (const [name, type, payload, expected] of badElements) {
  test(`Auto reports ${name} in an array and writes nothing`, async () => {
    await withClient({ [ARRAY]: { dataType: DataType[type], valueRank: 1 } }, async (h) => {
      h.send({ action: "write", topic: ARRAY + ";datatype=Auto", payload });
      await settle();
      assert.equal(h.log.write.length, 0);
      assert.ok(outputError(h).some((e) => e.startsWith(expected)), "output 2: " + JSON.stringify(outputError(h)));
    });
  });
}

test("Auto follows the payload when the variable is a single value or an array (ValueRank -3)", async () => {
  const ANY = "ns=4;s=PLC_PRG.any";
  await withClient({ [ANY]: { dataType: DataType.Int16, valueRank: -3 } }, async (h) => {
    h.send({ action: "write", topic: ANY + ";datatype=Auto", payload: "7" });
    h.send({ action: "write", topic: ANY + ";datatype=Auto", payload: [7, 8] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(h.log.write.map((w) => [w.value.value.arrayType, w.value.value.value]), [[undefined, 7], [1, [7, 8]]]);
  });
});

// ---------------------------------------------------------------------------------------------
// structures (ExtensionObject)
// ---------------------------------------------------------------------------------------------

const STRUCT = "ns=4;s=PLC_PRG.stData";
const STRUCT_TYPE = "ns=4;s=|type|PLC.Application.ST_Test";
const STRUCTS = { [STRUCT_TYPE]: { iVal: 0, rVal: 0, bVal: false, sName: "" } };
const structure = { [STRUCT]: { dataType: DataType.ExtensionObject, typeId: STRUCT_TYPE } };

test("Auto writes a structure: the datatype node comes from the server and a field that is not given gets the default of the datatype when the server has no value yet", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { iVal: 5, sName: "oven" } });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.equal(h.log.write.length, 1);
    assert.deepEqual([writtenVariant(h).dataType, writtenVariant(h).value], [DataType.ExtensionObject, { iVal: 5, rVal: 0, bVal: false, sName: "oven" }]);
    assert.ok(h.log.construct.includes(STRUCT_TYPE), "the structure is built from the datatype node of the variable");
  }, STRUCTS);
});

test("Auto writes a structure that is given as JSON text", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: ' {"iVal": 7, "bVal": true} ' });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual(writtenVariant(h).value, { iVal: 7, rVal: 0, bVal: true, sName: "" });
  }, STRUCTS);
});

test("Auto names the fields when a field of a structure does not exist", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: { IVal: 5, other: 1 } });
    await settle();
    assert.equal(h.log.write.length, 0, "a field with the wrong letter case would be ignored silently");
    assert.deepEqual(outputError(h), ["the payload: unknown field IVal (did you mean iVal?), other; the fields are iVal, rVal, bVal, sName"]);
  }, STRUCTS);
});

test("Auto reports a payload that is not an object for a structure", async () => {
  await withClient(structure, async (h) => {
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: 5 });
    h.send({ action: "write", topic: STRUCT + ";datatype=Auto", payload: "{not json" });
    await settle();
    assert.equal(h.log.write.length, 0);
    assert.equal(outputError(h).length, 2, "output 2: " + JSON.stringify(outputError(h)));
    assert.ok(outputError(h).some((e) => /must be an object with the fields of the structure/.test(e)), "output 2: " + JSON.stringify(outputError(h)));
    assert.ok(outputError(h).some((e) => /not valid JSON/.test(e)), "output 2: " + JSON.stringify(outputError(h)));
  }, STRUCTS);
});

test("Auto writes an array of structures, every element merged with the defaults when the server has no value yet", async () => {
  const LIST = "ns=4;s=PLC_PRG.aStData";
  await withClient({ [LIST]: { dataType: DataType.ExtensionObject, typeId: STRUCT_TYPE, valueRank: 1, arrayDimensions: [2] } }, async (h) => {
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 1 }, { rVal: 2.5, sName: "b" }] });
    await settle();
    assert.equal(h.errors.length, 0, "errors: " + JSON.stringify(h.errors));
    assert.deepEqual([writtenVariant(h).dataType, writtenVariant(h).arrayType], [DataType.ExtensionObject, 1]);
    assert.deepEqual(writtenVariant(h).value, [{ iVal: 1, rVal: 0, bVal: false, sName: "" }, { iVal: 0, rVal: 2.5, bVal: false, sName: "b" }]);
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 1 }] });
    h.send({ action: "write", topic: LIST + ";datatype=Auto", payload: [{ iVal: 1 }, { IVal: 2 }] });
    await settle();
    assert.equal(h.log.write.length, 1);
    assert.deepEqual(outputError(h), ["the variable is an array of 2 elements, the payload has 1", "element 1: unknown field IVal (did you mean iVal?); the fields are iVal, rVal, bVal, sName"]);
  }, STRUCTS);
});
