# Data access monitoring

The dashboard's **Data Access** page (`/access-monitoring`) shows the latest 100
server-received Firestore audit events, priorities, source IPs, identities,
operations and outcomes. Search and priority filters apply to that bounded feed.
Denied requests and deletion operations are flagged for review; these flags do
not prove that an attacker is present. No automatic blocking decisions are made.

The collector consumes **Google Cloud Audit Logs through a Pub/Sub log sink**.
Activity outside this dashboard can therefore be captured too. It stores only
selected metadata, not document contents, request/response bodies or JWTs.
Firebase caller subjects are extracted from third-party token payloads; missing
or redacted identities are labeled unavailable rather than assumed anonymous.

## Current exposure

The repository's reference `firestore.rules` retains the existing public read /
signed-in write policy for application collections during normal operation.
**This is not an adequate production authorization policy.** Its live deployment
has not been inspected. The mobile schema and permitted workflows are not fully
represented in this repository; replace that policy with collection-specific
ownership, field validation and participant rules after testing the mobile app.
Private profiles and chat messages must not remain publicly readable, and users
must not be able to edit subscription, moderation or role fields.

The new rules protect all four monitoring collections from client writes and
permit reads only with `admin: true` and `email_verified: true` token claims.
They also enforce an emergency lockdown for ordinary clients, including nested
documents. Only the server callable may change lockdown; changes are atomic with
their action-history records. The existing MFA-secret owner rule is preserved.
Lockdown does **not** revoke IAM, service-account or Admin SDK access, erase
previously downloaded data, or stop offline cache reads. Compromised server
credentials require separate IAM/key revocation. Browser TOTP remains a client
gate; it is not authoritative authorization for this callable.

## Activate in Firebase / Google Cloud

An operator with project administration access must perform these steps. Nothing
in the local build deploys rules, enables audit logging or configures alerts.

1. Confirm the target project and enable billing and the APIs needed for 2nd gen
   Firebase Functions, Pub/Sub and Cloud Logging. Install dependencies with
   `npm ci --prefix functions`. The deployed runtime is Node 22.
2. Create a dedicated runtime service account, for example
   `security-monitor@PROJECT_ID.iam.gserviceaccount.com`. Grant it Firestore data
   access (`roles/datastore.user`) and log writing (`roles/logging.logWriter`).
   Give the deployer permission to act as it. Do not use this account for other
   applications; its operations are deliberately excluded to prevent recursion.
3. Grant each approved operator the Firebase Auth custom claim `admin: true`
   using a trusted Admin SDK environment. Merge existing custom claims, do not
   replace unrelated claims. Verify their email. Operators must sign out and
   sign in afterward; the frontend email allow-list must also include them.
4. Deploy the backend with
   `firebase deploy --project PROJECT_ID --only functions:security-monitor`.
   When prompted for `SECURITY_MONITOR_SERVICE_ACCOUNT`, supply the dedicated
   account's full email. The functions use `us-central1`, matching this app's
   existing Functions client. Create/use Pub/Sub topic `thrifta-data-access`.
5. Enable **DATA_READ and DATA_WRITE audit logs** for `datastore.googleapis.com`
   in IAM & Admin → Audit Logs. Google uses that service setting for both the
   Datastore and Firestore APIs. Audit logging can incur charges. Do not exempt
   the identities you intend to monitor.
6. Create a Cloud Logging sink targeting
   `pubsub.googleapis.com/projects/PROJECT_ID/topics/thrifta-data-access`.
   Use the filter below, replacing the service-account email. Grant the sink's
   generated writer identity `roles/pubsub.publisher` on this topic. Keep other
   publishers restricted; any topic publisher can inject apparent audit events.

   ```text
   (protoPayload.serviceName="firestore.googleapis.com" OR protoPayload.serviceName="datastore.googleapis.com")
   (log_id("cloudaudit.googleapis.com/data_access") OR log_id("cloudaudit.googleapis.com/policy") OR log_id("cloudaudit.googleapis.com/activity"))
   NOT protoPayload.authenticationInfo.principalEmail="security-monitor@PROJECT_ID.iam.gserviceaccount.com"
   ```

7. Review and emulator-test `firestore.rules`, then deploy using
   `firebase deploy --project PROJECT_ID --only firestore:rules`. This affects
   the mobile app too. Do not retain an additional unconditional recursive allow
   in the console: Firestore allows are additive and would bypass protection.
8. Enable Firestore TTL on `security_events.expiresAt` for 30-day retention.
   Until TTL is enabled the records are retained indefinitely. TTL deletion is
   asynchronous. Restrict Cloud Logging access too: original audit logs can
   contain more sensitive fields than the dashboard copies.
9. Configure a Cloud Monitoring log-based alert for
   `jsonPayload.securityAlert=true`, scoped to these functions, with your chosen
   notification channel. The collector emits this for high-priority events and
   the callable emits it for lockdown changes. Also configure a Firestore audit
   log count metric grouped by caller IP/principal, with a threshold based on
   measured normal traffic, to detect spikes and scraping. The dashboard itself
   does not send email, SMS or background notifications.
10. Monitor collector errors, Pub/Sub oldest-unacked-message age and sink export
    errors; configure a dead-letter policy on the generated subscription for
    persistent failures. Event processing retries transient failures and
    deduplicates redelivery by stable audit-event identity. The last-received
    timestamp is activity evidence, **not a collector heartbeat or proof of full
    coverage**. Keep Cloud Logging as the independent investigation source.

## Verify before relying on it

- Generate a real mobile/web read, a successful write and a denied request in a
  staging project. Confirm the expected log fields and audit coverage in Logs
  Explorer, then in Data Access. Some methods or identities can be unavailable
  or redacted. Allow for log delivery latency.
- Verify a denied request and a deletion are high priority, and the configured
  notification channel receives an alert even with the dashboard closed.
- Sign in as a verified claimed admin within five minutes, provide a reason and
  enable lockdown in staging. Test ordinary clients lose both top-level and
  subcollection access, the admin retains access, the action is recorded and
  restoring access works. The UI reports a requested state because it cannot
  prove which rules are deployed. Do not test a production-wide shutdown casually.
- Keep point-in-time recovery/backups and server-enforced MFA as separate
  controls. Monitoring cannot guarantee prevention of future compromise.

## Local verification

```sh
npm run build
node --test tests/*.test.js
firebase emulators:exec --only firestore --project demo-thrifta-security 'node --test functions/test/firestoreSecurity.test.js'
```

The emulator suite checks protected reads, forbidden client writes/deletes,
nested paths, ordinary-client lockdown, admin access and restoration. The unit
suite checks metadata redaction, Firebase caller identity, retry identity,
collector recursion suppression, priority detection and callable authorization.
End-to-end sink delivery, IAM and notification channels need staging validation.

## Official references

- [Firestore audit logging](https://docs.cloud.google.com/firestore/native/docs/audit-logging)
- [Configure log sinks and destination permissions](https://docs.cloud.google.com/logging/docs/export/configure_export_v2)
- [Firebase custom claims](https://firebase.google.com/docs/auth/admin/custom-claims)
- [Pub/Sub function triggers](https://firebase.google.com/docs/functions/pubsub-events)
