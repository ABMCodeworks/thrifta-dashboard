import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAudit, canManageAccess } from "../functions/security/audit.js";

const monitor = "security-monitor@example.iam.gserviceaccount.com";
function entry(overrides = {}) {
  return {
    timestamp: "2026-10-22T10:00:00Z", insertId: "audit-123", logName: "projects/example/logs/data_access",
    protoPayload: {
      serviceName: "firestore.googleapis.com", methodName: "google.firestore.v1.Firestore.GetDocument",
      resourceName: "projects/example/databases/(default)/documents/users/123",
      authenticationInfo: { principalEmail: "operator@example.com" },
      requestMetadata: { callerIp: "203.0.113.1" },
      ...overrides,
    },
  };
}

test("records metadata only, with stable IDs for redelivery", () => {
  const raw = entry({ request: { password: "secret", document: { body: "private" } }, response: { data: "private" } });
  const event = normalizeAudit(raw, monitor);
  assert.equal(event.outcome, "allowed");
  assert.equal(event.severity, "info");
  assert.equal(event.id, normalizeAudit(structuredClone(raw), monitor).id);
  assert.doesNotMatch(JSON.stringify(event), /secret|private|password/);
});
test("rejects unrelated and malformed logs and ignores its own service account", () => {
  for (const raw of [null, {}, entry({ serviceName: "unrelated" }), entry({ methodName: "" }), { ...entry(), timestamp: "invalid" }, entry({ authenticationInfo: { principalEmail: monitor } })]) {
    assert.equal(normalizeAudit(raw, monitor), null);
  }
});
test("recognizes denied authorization and unauthenticated status", () => {
  for (const override of [{ status: { code: 7 } }, { status: { code: 16 } }, { authorizationInfo: [{ granted: false }] }]) {
    const event = normalizeAudit(entry(override), monitor);
    assert.equal(event.outcome, "denied");
    assert.equal(event.severity, "high");
  }
});
test("recognizes deletion inside commits and explicit delete methods", () => {
  for (const override of [{ methodName: "google.firestore.v1.Firestore.DeleteDocument" }, { request: { writes: [{ delete: "users/private" }] } }]) {
    assert.equal(normalizeAudit(entry(override), monitor).reason, "Deletion operation");
  }
});
test("extracts Firebase subject without persisting token contents or assuming redaction means anonymous", () => {
  const raw = entry({ authenticationInfo: { thirdPartyPrincipal: { header: { key: "sensitive" }, payload: { sub: "firebase-uid", email: "private", token: "sensitive" } } } });
  const event = normalizeAudit(raw, monitor);
  assert.equal(event.actor, "firebase-uid");
  assert.doesNotMatch(JSON.stringify(event), /sensitive|private/);
  assert.equal(normalizeAudit(entry({ authenticationInfo: {} }), monitor).actor, "Identity unavailable");
});
test("non-permission failures remain errors", () => {
  assert.equal(normalizeAudit(entry({ status: { code: 13 } }), monitor).outcome, "error");
});
test("lockdown requires a verified server admin and a recent non-future auth time", () => {
  const now = 1000000;
  const auth = { token: { admin: true, email_verified: true, auth_time: 900 } };
  assert.equal(canManageAccess(auth, now), true);
  for (const override of [{ admin: false }, { admin: "true" }, { email_verified: false }, { auth_time: 699 }, { auth_time: 1001 }, { auth_time: undefined }]) {
    assert.equal(canManageAccess({ token: { ...auth.token, ...override } }, now), false);
  }
  assert.equal(canManageAccess(null, now), false);
});
