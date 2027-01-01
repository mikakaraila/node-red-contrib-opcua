const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const test = require("node:test");

// When a server comes back after an outage, node-opcua repairs the session
// while the client node re-creates its subscription. If the subscription's
// "started" event fires while the session is still invalid,
// ClientMonitoredItem.create throws ("expecting a valid session here"). The
// client node logged that and then called .on() on the undefined monitored
// item, which rejected inside the event handler and crashed Node-RED.
function loadClientNode(opcuaOverrides) {
  const certificateManager = {
    async initialize() {},
    trustedFolder: "trusted",
    rejectedFolder: "rejected",
    crlFolder: "crl",
    issuersCertFolder: "issuers",
    issuersCrlFolder: "issuers-crl"
  };

  class MockClient extends EventEmitter {
    constructor() {
      super();
      this.clientCertificateManager = certificateManager;
    }

    async connect() {
      this.connected = true;
    }

    async createSession() {
      return { sessionId: "active", isReconnecting: false, isChannelValid: () => true };
    }

    async closeSession() {}

    async disconnect() {}
  }

  const subscriptions = [];
  class MockSubscription extends EventEmitter {
    constructor() {
      super();
      this.subscriptionId = 1;
      this.isActive = false;
    }

    terminate() {}
  }

  const opcua = Object.assign({
    AttributeIds: { Value: 13, EventNotifier: 12 },
    DataType: { Null: 0, NodeId: 17 },
    MessageSecurityMode: { None: 1 },
    OPCUAClient: { create: () => new MockClient() },
    ClientSubscription: {
      create() {
        const subscription = new MockSubscription();
        subscriptions.push(subscription);
        return subscription;
      }
    },
    ClientMonitoredItem: {
      create() {
        throw new Error("expecting a valid session here");
      }
    },
    coerceNodeId: (value) => ({ isEmpty: () => false, toString: () => String(value) }),
    SecurityPolicy: { None: "None" },
    TimestampsToReturn: { Both: 2, Neither: 3 },

    DataTypeExtractStrategy: { Both: 3 },
    UserTokenType: { Anonymous: 0, Certificate: 2, UserName: 1 }
  }, opcuaOverrides);

  const identity = (value) => value;
  const chalk = new Proxy(identity, { get: () => identity });
  const basics = {
    calc_milliseconds_by_time_and_unit: () => 1000,
    get_node_status: (status) => ({ fill: "green", shape: "dot", status }),
    getSubscriptionParameters: () => ({})
  };
  const stubs = {
    "async": { queue: function () { return { push() {} }; } },
    "chalk": chalk,
    "flatted": { stringify: JSON.stringify },
    "lodash.clonedeep": (value) => value,
    "node-opcua": opcua,
    "node-opcua-client-crawler": { NodeCrawler: class {} },
    "node-opcua-crypto": {},
    "node-opcua-file-transfer": {},
    "./opcua-basics": basics,
    "./utils": { createClientCertificateManager: () => certificateManager, initializeClientCertificateManager: async () => {} }
  };

  const errors = [];
  const handlers = {};
  let ClientNode;
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (Object.hasOwn(stubs, request)) {
      return stubs[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    delete require.cache[require.resolve("../opcua/102-opcuaclient")];
    const registerClientNode = require("../opcua/102-opcuaclient");
    registerClientNode({
      nodes: {
        createNode(node) {
          Object.assign(node, {
            debug() {},
            error(text, detail) { errors.push(`${String(text)} ${String(detail)}`); },
            on(event, handler) { handlers[event] = handler; },
            send() {},
            status() {},
            warn() {}
          });
        },
        getNode() {
          return {
            endpoint: "opc.tcp://localhost:4840",
            login: false,
            none: true,
            securityMode: "None",
            securityPolicy: "None",
            usercert: false
          };
        },
        registerType(name, constructor) {
          if (name === "OpcUa-Client") ClientNode = constructor;
        }
      },
      settings: { verbose: false }
    });
  } finally {
    Module._load = originalLoad;
  }
  return { ClientNode, errors, handlers, subscriptions };
}

async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("a monitored item that cannot be created on \"started\" does not crash Node-RED", async () => {
    const { ClientNode, errors, handlers, subscriptions } = loadClientNode();
    const node = new ClientNode({
      action: "subscribe",
      endpoint: "endpoint",
      keepsessionalive: false,
      name: "client",
      time: 1,
      timeUnit: "s"
    });
    await settle();
    assert.ok(node.session, "the mocked session is up");

    const rejections = [];
    const onRejection = (reason) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      handlers.input({ topic: "ns=3;s=MachineRunning", payload: "" }, () => {}, () => {});
      assert.equal(subscriptions.length, 1, "a subscription is created for the first msg");
      // The server confirms the subscription while the session is invalid.
      subscriptions[0].isActive = true;
      subscriptions[0].emit("started");
      await settle();
    } finally {
      process.removeListener("unhandledRejection", onRejection);
      if (handlers.close) await handlers.close(() => {});
    }

    assert.deepEqual(rejections.map(String), []);
    assert.ok(
      errors.some((text) => text.includes("expecting a valid session here")),
      `the failure is still reported through node.error: ${JSON.stringify(errors)}`
    );
  });
