const assert = require("node:assert/strict");
const test = require("node:test");

// utils.js exported initializeClientCertificateManager without defining it, so loading it threw a ReferenceError
// and no OPC UA node could be loaded at all.
test("utils.js loads and every function the nodes import from it exists", () => {
  const utils = require("../opcua/utils");
  for (const name of ["createClientCertificateManager", "initializeClientCertificateManager", "createServerCertificateManager", "createUserCertificateManager"]) {
    assert.equal(typeof utils[name], "function", name);
  }
});
