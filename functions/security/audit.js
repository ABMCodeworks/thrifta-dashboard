import { createHash } from "node:crypto";

const text = (value, max = 512) => typeof value === "string" ? value.slice(0, max) : "";

// Keep metadata only: never persist request/response bodies, tokens or document data.
export function normalizeAudit(entry, monitorServiceAccount) {
  const payload = entry?.protoPayload;
  if (!["firestore.googleapis.com", "datastore.googleapis.com"].includes(payload?.serviceName)) return null;
  const identity = payload.authenticationInfo;
  const claims = identity?.thirdPartyPrincipal?.payload;
  const actor = text(identity?.principalEmail || identity?.principalSubject || claims?.sub || claims?.user_id);
  // Essential recursion guard: our Firestore writes themselves generate audit logs.
  if (actor === monitorServiceAccount) return null;
  const timestamp = new Date(entry.timestamp);
  if (!Number.isFinite(timestamp.getTime())) return null;
  const method = text(payload.methodName);
  if (!method) return null;
  const statusCode = Number(payload.status?.code || 0);
  const denied = [7, 16].includes(statusCode) || (Array.isArray(payload.authorizationInfo)
    && payload.authorizationInfo.some(p => p?.granted === false));
  const destructive = /Delete|Drop|BulkDelete/.test(method) || (Array.isArray(payload.request?.writes)
    && payload.request.writes.some(w => typeof w?.delete === "string"));
  const outcome = denied ? "denied" : statusCode !== 0 ? "error" : "allowed";
  const reason = denied ? "Access denied" : destructive ? "Deletion operation" : !actor ? "Identity unavailable" : "Data access";
  const event = {
    timestamp: timestamp.toISOString(),
    actor: actor || "Identity unavailable",
    ip: text(payload.requestMetadata?.callerIp, 128) || "Unavailable",
    method,
    resource: text(payload.resourceName, 1024) || "Unavailable",
    outcome,
    severity: denied || destructive ? "high" : !actor || outcome === "error" ? "warning" : "info",
    reason,
    source: "cloud-audit-logs",
  };
  // Stable identity across Pub/Sub redelivery, without copying raw log contents.
  const id = createHash("sha256").update(JSON.stringify([entry.logName, entry.insertId, event])).digest("hex");
  return { id, ...event };
}

export function canManageAccess(auth, now = Date.now()) {
  const token = auth?.token;
  const age = now / 1000 - token?.auth_time;
  return token?.admin === true && token?.email_verified === true && Number.isFinite(age) && age >= 0 && age <= 300;
}
