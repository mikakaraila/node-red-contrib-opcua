// OpcUa-Item node: type "Auto" passes the value on, the client node detects the datatype.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

function createItemNode(config) {
  const converted = [];
  const stubs = {
    "node-opcua": {},
    "flatted": { parse: JSON.parse, stringify: JSON.stringify },
    "./opcua-basics": { build_new_value_by_datatype: (datatype, value) => { converted.push([datatype, value]); return "converted:" + value; } },
  };
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.hasOwn(stubs, request)) return stubs[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  const modulePath = require.resolve("../opcua/101-opcuaitem");
  delete require.cache[modulePath];
  let ItemNode;
  const handlers = {};
  const sent = [];
  try {
    require(modulePath)({
      nodes: {
        createNode(node) { Object.assign(node, { on(event, handler) { handlers[event] = handler; }, send(msg) { sent.push(msg); }, warn() {}, debug() {} }); },
        registerType(name, constructor) { ItemNode = constructor; },
      },
    });
  } finally {
    Module._load = originalLoad;
    delete require.cache[modulePath];
  }
  new ItemNode({ item: "ns=4;s=PLC_PRG.iInt", name: "iInt", ...config });
  return { send: (msg) => handlers.input(msg), sent, converted };
}

test("type Auto passes the payload on unchanged and sets datatype Auto", () => {
  const item = createItemNode({ datatype: "Auto" });
  item.send({ payload: "7" });
  assert.equal(item.sent.length, 1);
  assert.equal(item.sent[0].topic, "ns=4;s=PLC_PRG.iInt");
  assert.equal(item.sent[0].datatype, "Auto");
  assert.equal(item.sent[0].payload, "7");
  assert.equal(item.converted.length, 0, "the client converts it after detecting the datatype");
});

test("type Auto uses the value of the node when the payload is empty", () => {
  const item = createItemNode({ datatype: "Auto", value: "42" });
  item.send({ payload: "" });
  assert.equal(item.sent[0].payload, "42");
});

test("type Auto keeps a numeric payload", () => {
  const item = createItemNode({ datatype: "Auto", value: "42" });
  item.send({ payload: 0 });
  assert.equal(item.sent[0].payload, 0);
});

test("a type that is selected still converts the payload", () => {
  const item = createItemNode({ datatype: "Int16" });
  item.send({ payload: "7" });
  assert.equal(item.sent[0].datatype, "Int16");
  assert.match(item.sent[0].payload, /^converted:/);
  assert.ok(item.converted.length >= 1 && item.converted.every(([datatype]) => datatype === "Int16"));
});

test("the editor lists Auto first and uses it as the default type of a new node", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "opcua", "101-opcuaitem.html"), "utf8");
  assert.match(html, /datatype:\s*\{\s*value:\s*"Auto"/, "the default value of the datatype");
  const options = [...html.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(options[0], "Auto", "the first option of the type list");
  assert.equal(options.filter((o) => o === "Auto").length, 1, "Auto is listed once");
});
