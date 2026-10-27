import React, { useEffect, useState } from "react";
import { collection, doc, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { useAuth } from "../AuthContext";
import { db, functions } from "../firebase";

const formatTime = value => value?.toDate ? value.toDate().toLocaleString() : value ? new Date(value).toLocaleString() : "Not received";

export default function AccessMonitoring() {
  const { user } = useAuth();
  const [authorized, setAuthorized] = useState(null);
  const [events, setEvents] = useState([]);
  const [status, setStatus] = useState(null);
  const [control, setControl] = useState(undefined);
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    user.getIdTokenResult().then(result => {
      if (active) setAuthorized(result.claims.admin === true);
    }).catch(() => { if (active) setError("Could not verify your admin role. Sign in again."); });
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (!authorized) return;
    const failed = () => { setError("Monitoring data is unavailable. Check deployed rules, your admin claim and Firebase connectivity."); setLoading(false); };
    const unsubscribers = [
      onSnapshot(query(collection(db, "security_events"), orderBy("receivedAt", "desc"), limit(100)), snapshot => {
        setEvents(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
        setLoading(false);
      }, failed),
      onSnapshot(doc(db, "security_monitor", "status"), snapshot => setStatus(snapshot.data() || null), failed),
      onSnapshot(doc(db, "security_control", "access"), snapshot => setControl(snapshot.data() || null), failed),
      onSnapshot(query(collection(db, "security_actions"), orderBy("updatedAt", "desc"), limit(5)), snapshot => setActions(snapshot.docs.map(d => ({ id: d.id, ...d.data() }))), failed),
    ];
    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  }, [authorized]);

  async function toggleLockdown() {
    const enabled = control?.enabled !== true;
    if (!window.confirm(enabled
      ? "Enable emergency lockdown? Ordinary web and mobile clients will lose database access once the matching rules are deployed."
      : "Restore ordinary client access under the deployed Firestore rules?")) return;
    setBusy(true);
    setError("");
    try {
      await httpsCallable(functions, "setDataAccessLockdown")({ enabled, reason });
      setReason("");
    } catch (err) {
      setError(err.code === "functions/permission-denied"
        ? "Sign out and sign in again, then retry within five minutes. A verified account with a server-issued admin claim is required."
        : "Could not change lockdown. Check the deployed function and connectivity, then retry.");
    } finally { setBusy(false); }
  }

  const filtered = events.filter(event => (filter === "all" || event.severity === filter)
    && [event.actor, event.ip, event.resource, event.method].join(" ").toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Data access monitoring</h1>
        <p className="mt-1 text-sm text-slate-500">Server-sourced Firestore audit activity and emergency response.</p>
      </div>
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
        <strong>Setup and access rules need verification.</strong> This view cannot verify your deployed rules or full audit coverage.
        The repository’s normal access policy still allows public reads and signed-in writes. Monitoring alone does not prevent unauthorized access.
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}</p>}
      {authorized === null && !error && <p role="status">Checking admin access…</p>}
      {authorized === false && <section className="card p-6"><h2 className="font-semibold">Server admin role required</h2><p className="mt-2 text-sm text-slate-600">An operator must grant your account the Firebase custom claim <code>admin: true</code>. Then sign out and sign in again. The dashboard email allow-list does not grant access to these records.</p></section>}
      {authorized && <>
        <div className="grid gap-4 sm:grid-cols-3">
          {[
            ["Recent events", events.length],
            ["High priority in latest 100", events.filter(event => event.severity === "high").length],
            ["Last event received", formatTime(status?.lastReceivedAt)],
          ].map(([label, value]) => <section key={label} className="card p-5"><p className="text-sm text-slate-500">{label}</p><p className="mt-2 text-xl font-semibold text-slate-900">{value}</p></section>)}
        </div>
        <section className="card p-6">
          <h2 className="text-lg font-semibold">Emergency lockdown: {control === undefined ? "loading" : control?.enabled === true ? "requested on" : control ? "off" : "not configured"}</h2>
          <p className="mt-2 text-sm text-slate-600">Blocks ordinary web and mobile database access when the matching Firestore rules are deployed. Verified admins retain access. IAM and Admin SDK access require separate revocation.</p>
          <label className="mt-4 block text-sm font-medium" htmlFor="lockdown-reason">Reason for change</label>
          <input id="lockdown-reason" value={reason} maxLength={300} onChange={event => setReason(event.target.value)} placeholder="Describe the incident or reason for restoring access" className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2" />
          <button onClick={toggleLockdown} disabled={busy || loading || control === undefined || !!error || reason.trim().length < 10} className="mt-3 rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{busy ? "Saving…" : control?.enabled ? "Restore client access" : "Enable emergency lockdown"}</button>
          <p className="mt-2 text-xs text-slate-500">Requires a new sign-in within the last five minutes. Every change is recorded by the server.</p>
          {actions.length > 0 && <ul className="mt-4 space-y-2 text-sm text-slate-600" aria-label="Recent lockdown changes">{actions.map(action => <li key={action.id}>{formatTime(action.updatedAt)} · {action.enabled ? "Lockdown enabled" : "Access restored"} · {action.updatedBy} · {action.reason}</li>)}</ul>}
        </section>
        <section className="card overflow-hidden">
          <div className="space-y-3 p-5">
            <h2 className="text-lg font-semibold">Recent access activity</h2>
            <p className="text-sm text-slate-500">Latest 100 received records. High priority flags denied requests and deletion operations for review; these can include legitimate activity. Missing identities may be redacted.</p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input aria-label="Search access activity" placeholder="Search actor, IP, resource or method" value={search} onChange={event => setSearch(event.target.value)} className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select aria-label="Filter by severity" value={filter} onChange={event => setFilter(event.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm"><option value="all">All priorities</option><option value="high">High priority</option><option value="warning">Warning</option><option value="info">Information</option></select>
            </div>
          </div>
          {loading ? <p className="p-5" role="status">Loading audit activity…</p> : !events.length ? <p className="p-5 text-sm text-slate-600">No audit events received. Enable Data Access logs, deploy the collector and configure the Pub/Sub log sink. An empty feed does not confirm that your data is secure.</p> : !filtered.length ? <p className="p-5 text-sm">No events match these filters.</p> :
            <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-600"><tr>{["Time", "Priority / result", "Actor / source IP", "Operation / resource"].map(label => <th key={label} className="px-5 py-3">{label}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{filtered.map(event => <tr key={event.id} className="align-top"><td className="whitespace-nowrap px-5 py-4 text-xs">{formatTime(event.timestamp)}</td><td className="px-5 py-4"><span className={`rounded-full px-2 py-1 text-xs font-medium ${event.severity === "high" ? "bg-red-50 text-red-700" : event.severity === "warning" ? "bg-amber-50 text-amber-800" : "bg-slate-100 text-slate-700"}`}>{event.severity} · {event.outcome}</span><p className="mt-2 text-xs text-slate-500">{event.reason}</p></td><td className="max-w-xs break-words px-5 py-4 text-xs">{event.actor}<p className="mt-1 text-slate-500">{event.ip}</p></td><td className="max-w-sm break-all px-5 py-4 text-xs">{event.method}<p className="mt-1 text-slate-500">{event.resource}</p></td></tr>)}</tbody></table></div>}
        </section>
      </>}
    </div>
  );
}
