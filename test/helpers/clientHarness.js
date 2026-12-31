// Tests for the robustness of the OPC UA client node:
//  - an action that fails must be reported, never become an unhandled promise rejection
//    (an unhandled rejection terminates the whole Node-RED process)
//  - closing the node must disconnect the client
//  - a write with a value that does not match the datatype is reported clearly
//  - the liveness watchdog reads the server state
//  - subscriptions keep delivering values when the triggering msg has a circular reference
//
// The OPC UA library is stubbed. The stubs validate values like the real library does:
// a Variant throws for a value that does not fit its datatype.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");

const ENDPOINT = "opc.tcp://localhost:4840";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await tick(); };

const DataType = {
  Null: 0, Boolean: 1, SByte: 2, Byte: 3, Int16: 4, UInt16: 5, Int32: 6, UInt32: 7, Int64: 8, UInt64: 9, Float: 10, Double: 11,
  String: 12, DateTime: 13, NodeId: 17, LocalizedText: 21, ExtensionObject: 22,
};
for (const [name, value] of Object.entries({ ...DataType })) DataType[value] = name; // like a TypeScript enum: both directions

// JSON.stringify that survives circular references, like the flatted package used by the node
function safeStringify(value) {
  const seen = new WeakSet();
  return JSON.stringify(value, (key, v) => {
    if (typeof v === "object" && v !== null) {
      if (seen.has(v)) return "[Circular]";
      seen.add(v);
    }
    return v;
  });
}

function createClientNode() {
  const log = { read: [], write: [], register: [], unregister: [], browse: [], monitorItems: [], detect: [], convert: [], construct: [], clientsCreated: 0, disconnects: 0 };
  const errors = [];
  const errorMsgs = []; // the msg that was passed to node.error
  const statuses = [];
  const sent = [];
  const handlers = {};
  const subscriptions = [];
  const monitoredItems = [];
  // nodes: the variables of the mocked server, by nodeId: { dataType, valueRank, arrayDimensions, typeId };
  // structs: the default values of a structure, by the nodeId of its datatype; writeStatus: status code of a write
  // values: the current value of a variable by nodeId (the Value attribute), valueStatus: a status name that reading it answers
  // writeLatency: milliseconds before a write is answered; writeUpdatesValues: a write changes the value that is read; unprintable: structures that are built cannot be shown with JSON.stringify
  const state = { readFails: false, disconnectDelay: false, nodes: {}, structs: {}, writeStatus: null, values: {}, valueStatus: null, writeLatency: 0, writeUpdatesValues: false, unprintable: false };

  const certificateManager = {
    async initialize() {},
    trustedFolder: "trusted", rejectedFolder: "rejected", crlFolder: "crl", issuersCertFolder: "issuers", issuersCrlFolder: "issuers-crl"
  };

  const good = { isGoodish: () => true, description: "Good", name: "Good", toString: () => "Good" };
  const bad = (name) => ({ isGoodish: () => false, description: name, name, toString: () => name });

  function makeSession() {
    const session = {
      sessionId: "active",
      isReconnecting: false,
      isChannelValid: () => true,
      async read(arg) {
        log.read.push(arg);
        const id = arg && arg.nodeId;
        if (state.readFails) throw new Error("BadConnectionClosed"); // a dead channel fails every read
        if (typeof id === "string" && !/^(ns=\d+;)?[isgb]=/.test(id)) throw new Error("String cannot be coerced to a nodeId : " + id);
        if (arg && arg.attributeId === 14) { // DataType: the datatype node of a structure
          const info = state.nodes[id];
          return { statusCode: good, value: { value: { toString: () => (info && info.typeId) } } };
        }
        if (arg && arg.attributeId === 16) { // ArrayDimensions
          const info = state.nodes[id];
          return { statusCode: good, value: { value: (info && info.arrayDimensions) || null } };
        }
        if (arg && arg.attributeId === 15) { // ValueRank
          const info = state.nodes[id];
          if (!info) return { statusCode: bad("BadNodeIdUnknown"), value: { value: null } };
          return { statusCode: good, value: { value: info.valueRank === undefined ? -1 : info.valueRank } };
        }
        if (arg && arg.attributeId === 13 && state.valueStatus) return { statusCode: bad(state.valueStatus), value: { value: null } };
        if (arg && arg.attributeId === 13 && state.values[id] !== undefined) return { statusCode: good, value: { value: structuredClone(state.values[id]) } };
        return { statusCode: good, value: { dataType: DataType.Null, value: null } };
      },
      async constructExtensionObject(typeId, initial) { // the default object of a structure with the given values
        log.construct.push(typeId.toString());
        return { ...structuredClone(state.structs[typeId.toString()] || {}), ...initial };
      },
      async getBuiltInDataType(nodeid) {
        const key = nodeid.toString();
        log.detect.push(key);
        const info = state.nodes[key];
        if (!info) throw new Error("BadNodeIdUnknown");
        return info.dataType;
      },
      write(nodeToWrite, callback) {
        log.write.push(nodeToWrite);
        const answer = () => {
          // the value that is written is the value that is read from then on (a structure; one write at a time is enough here)
          if (state.writeUpdatesValues && !Array.isArray(nodeToWrite)) state.values[nodeToWrite.nodeId] = structuredClone(nodeToWrite.value.value.value);
          callback(null, state.writeStatus || good);
        };
        if (state.writeLatency) setTimeout(answer, state.writeLatency); else answer();
      },
      async registerNodes(nodes) { log.register.push(nodes); return nodes; },
      async unregisterNodes(nodes) { log.unregister.push(nodes); return nodes; },
      async browse(nodeId) { log.browse.push(nodeId); return { references: [] }; },
      close(callback) { if (callback) callback(); return Promise.resolve(); },
    };
    return session;
  }

  class MockClient extends EventEmitter {
    constructor() { super(); this.clientCertificateManager = certificateManager; }
    async connect() {}
    async createSession() { return makeSession(); }
    disconnect(callback) {
      log.disconnects++;
      if (state.disconnectDelay) setImmediate(() => callback && callback()); else if (callback) callback();
      return undefined;
    }
  }

  class Variant {
    constructor(options) {
      // like node-opcua: a value that does not fit the datatype fails an assertion without a message
      if (!options.arrayType) { // a single value (the checks of an array are not simulated)
        if (options.dataType === DataType.Int16 && !(Number.isInteger(options.value) && options.value >= -32768 && options.value <= 32767)) throw new Error();
        if (options.dataType === DataType.String && typeof options.value !== "string") throw new Error();
      }
      Object.assign(this, options);
    }
  }
  class DataValue { constructor(options) { Object.assign(this, options); } }
  class LocalizedText { constructor(options) { Object.assign(this, options); } }
  // like node-opcua: a field of an ExtensionObject that does not fit its datatype fails while the request is encoded
  class BinaryStream { constructor(size) { this.size = size; } }
  class WriteRequest {
    constructor(options) { Object.assign(this, options); }
    binaryStoreSize() { return 100; }
    encode() {
      for (const n of this.nodesToWrite) {
        const v = n.value && n.value.value && n.value.value.value;
        if (v && typeof v.iVal === "string") throw new Error(); // like node-opcua: a field of the wrong type fails an assertion without a message
        if (v && v.byteField !== undefined && !(Number.isInteger(v.byteField) && v.byteField >= 0 && v.byteField <= 255)) {
          throw new RangeError('The value of "value" is out of range. It must be >= 0 and <= 255. Received ' + v.byteField);
        }
      }
    }
  }
  class NumericRange { constructor(text) { this.text = text; } }

  const opcua = {
    AttributeIds: { Value: 13, DataType: 14, ValueRank: 15, ArrayDimensions: 16 },
    DataType,
    DataValue,
    NumericRange,
    Variant,
    WriteRequest,
    BinaryStream,
    MessageSecurityMode: { None: 1 },
    SecurityPolicy: { None: "None" },
    TimestampsToReturn: { Both: 3, Neither: 0 },

    DataTypeExtractStrategy: { Both: 3 },
    UserTokenType: { Anonymous: 0, Certificate: 2, UserName: 1 },
    StatusCodes: { Good: good },
    LocalizedText,
    VariantArrayType: { Array: 1, Matrix: 2 },
    OPCUAClient: { create() { log.clientsCreated++; return new MockClient(); } },
    coerceNodeId(s) {
      if (typeof s !== "string" || !/^(ns=\d+;)?[isgb]=/.test(s)) throw new Error("String cannot be coerced to a nodeId : " + s);
      return { toString: () => s, isEmpty: () => false };
    },
    makeBrowsePath: () => ({}),
    resolveNodeId: (s) => { // like node-opcua: a string that is no nodeId is refused
      if (typeof s === "string" && !/^(ns=\d+;)?[isgb]=/.test(s)) throw new Error("String cannot be coerced to a nodeId : " + s);
      return s;
    },
    extractConditionFields: async () => [],
    constructEventFilter: () => ({}),
    ofType: () => ({}),
    DataChangeFilter: class { constructor(o) { Object.assign(this, o); } },
    DataChangeTrigger: { StatusValue: 1 },
    DeadbandType: { Absolute: 1, Percent: 2 },
    ClientSubscription: {
      create() {
        const sub = new EventEmitter();
        Object.assign(sub, {
          subscriptionId: 1, isActive: true, terminate() {}, toString: () => "subscription",
          async monitorItems(items) { log.monitorItems.push(items); return new EventEmitter(); },
        });
        subscriptions.push(sub);
        return sub;
      },
    },
    ClientMonitoredItem: {
      create() {
        const item = new EventEmitter();
        item.toString = () => "monitoredItem";
        monitoredItems.push(item);
        return item;
      },
    },
  };

  const identity = (value) => value;
  const chalk = new Proxy(identity, { get: () => identity });
  const stubs = {
    "async": { queue: function () { return { push() {} }; } },
    "chalk": chalk,
    "flatted": { stringify: safeStringify },
    "lodash.clonedeep": (value) => { // deep copy that survives circular references
      const copy = structuredClone(value);
      if (state.unprintable && copy && typeof copy === "object") { // a cloned DynamicExtensionObject of node-opcua cannot be shown: JSON.stringify throws "missing schema"
        Object.defineProperty(copy, "toJSON", { enumerable: false, value() { throw new Error("DynamicExtensionObject.schema: missing schema"); } });
      }
      return copy;
    },
    "node-opcua": opcua,
    "node-opcua-client-crawler": { NodeCrawler: class {} },
    "node-opcua-crypto": {},
    "node-opcua-file-transfer": {},
    "./opcua-basics": {
      calc_milliseconds_by_time_and_unit: () => 1000,
      get_node_status: (status) => ({ fill: "green", shape: "dot", status }),
      getSubscriptionParameters: () => ({}),
      getEventSubscriptionParameters: () => ({}),
      build_new_dataValue: (datatype, value) => datatype.endsWith(" Array") // like the real conversion: an array of the base type
        ? { dataType: DataType[datatype.replace(" Array", "")], value: Array.isArray(value) ? value : value.value, arrayType: 1 }
        : ({
        dataType: DataType[datatype],
        // like the real conversion: 64-bit values arrive as { value } (see build_new_value_by_datatype)
        value: datatype === "Int16" ? parseInt(value) : datatype === "Boolean" ? Boolean(value && value !== "false")
          : (datatype === "Int64" || datatype === "UInt64") ? value.value : value,
      }),
      build_new_value_by_datatype: (datatype, value) => { log.convert.push([datatype, value]); return value; },
    },
    "./utils": { createClientCertificateManager: () => certificateManager, initializeClientCertificateManager: async () => {} },
  };

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.hasOwn(stubs, request)) return stubs[request];
    return originalLoad.call(this, request, parent, isMain);
  };
  const cloned = []; // msgs that were cloned with RED.util.cloneMessage
  let ClientNode;
  const modulePath = require.resolve("../../opcua/102-opcuaclient");
  delete require.cache[modulePath];
  try {
    require(modulePath)({
      nodes: {
        createNode(node) {
          Object.assign(node, {
            debug() {},
            error(text, msg) { errors.push(String(text)); errorMsgs.push(msg); },
            on(event, handler) { handlers[event] = handler; },
            send(msg) { sent.push(msg); },
            status(status) { statuses.push(status); },
            warn() {},
          });
        },
        getNode() { return { endpoint: ENDPOINT, login: false, none: true, securityMode: "None", securityPolicy: "None", usercert: false }; },
        registerType(name, constructor) { if (name === "OpcUa-Client") ClientNode = constructor; },
      },
      settings: { verbose: false },
      util: { // like RED.util.cloneMessage: req and res are kept as they are, the rest is cloned
        cloneMessage(msg) {
          cloned.push(msg);
          const { req, res } = msg;
          delete msg.req; delete msg.res;
          const copy = require("lodash.clonedeep")(msg);
          if (req) { copy.req = req; msg.req = req; }
          if (res) { copy.res = res; msg.res = res; }
          return copy;
        },
      },
    });
  } finally {
    Module._load = originalLoad;
    delete require.cache[modulePath];
  }

  // an unhandled rejection must not be hidden by, or attributed to, the test runner
  const unhandled = [];
  const previous = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", (reason) => unhandled.push(reason));

  const node = new ClientNode({ action: "read", endpoint: "endpoint", keepsessionalive: false, name: "client", time: 1, timeUnit: "s" });

  return {
    node, log, errors, errorMsgs, statuses, sent, handlers, unhandled, state, subscriptions, monitoredItems,
    send: (msg) => handlers.input(msg),
    cloned,
    async connect() { await settle(); assert.ok(node.session, "the node must have a session"); },
    async dispose() {
      // stops the liveness watchdog so the test process can exit
      try { await handlers.close(() => {}); } catch (e) { /* ignore */ }
      process.removeAllListeners("unhandledRejection");
      previous.forEach((l) => process.on("unhandledRejection", l));
    },
  };
}

module.exports = { createClientNode, settle, tick, DataType, ENDPOINT };
