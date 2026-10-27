import { initializeApp } from "firebase-admin/app";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { onMessagePublished } from "firebase-functions/v2/pubsub";
import { onCall, HttpsError } from "firebase-functions/v2/https";
import { defineString } from "firebase-functions/params";
import * as logger from "firebase-functions/logger";
import { normalizeAudit, canManageAccess } from "./security/audit.js";

initializeApp();
const db = getFirestore();
const serviceAccount = defineString("SECURITY_MONITOR_SERVICE_ACCOUNT", {
  description: "Dedicated runtime service account email for the security monitor (excluded from the log sink).",
});

export const ingestDataAccess = onMessagePublished({
  topic: "thrifta-data-access",
  serviceAccount,
  retry: true,
  maxInstances: 10,
}, async (event) => {
  let entry;
  try {
    entry = event.data.message.json;
  } catch {
    logger.error("Invalid audit message; expected a Cloud Logging JSON entry");
    return;
  }
  const normalized = normalizeAudit(entry, serviceAccount.value());
  if (!normalized) return;
  const { id, ...data } = normalized;
  const created = await db.runTransaction(async transaction => {
    const ref = db.doc(`security_events/${id}`);
    if ((await transaction.get(ref)).exists) return false;
    transaction.create(ref, {
      ...data,
      receivedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86400000),
    });
    transaction.set(db.doc("security_monitor/status"), {
      lastReceivedAt: FieldValue.serverTimestamp(),
      source: "cloud-audit-logs",
    });
    return true;
  });
  if (created && data.severity === "high") {
    logger.warn("Suspicious data access", { securityAlert: true, eventId: id, reason: data.reason });
  }
});

export const setDataAccessLockdown = onCall({ serviceAccount, maxInstances: 2 }, async request => {
  if (!canManageAccess(request.auth)) {
    throw new HttpsError("permission-denied", "A verified admin must sign in again within the last five minutes.");
  }
  if (typeof request.data?.enabled !== "boolean") throw new HttpsError("invalid-argument", "enabled must be boolean");
  const reason = typeof request.data.reason === "string" ? request.data.reason.trim().slice(0, 300) : "";
  if (reason.length < 10) throw new HttpsError("invalid-argument", "Provide a reason of at least 10 characters.");
  // Atomic state and immutable action history. Clients cannot write either collection.
  const batch = db.batch();
  const action = {
    enabled: request.data.enabled, reason,
    updatedBy: request.auth.uid,
    updatedAt: FieldValue.serverTimestamp(),
  };
  batch.set(db.doc("security_control/access"), action);
  batch.create(db.collection("security_actions").doc(), action);
  await batch.commit();
  logger.warn("Data access lockdown changed", { securityAlert: true, enabled: action.enabled, actor: action.updatedBy });
  return { enabled: action.enabled };
});
