// src/pages/UserManagement.jsx
import React, { useEffect, useState, useRef } from "react";
import {
  collection,
  onSnapshot,
  query,
  where,
  orderBy,
  getDocs,
  getDoc,
  deleteDoc,
  doc,
  updateDoc,
  addDoc,
  setDoc,
  serverTimestamp,
  increment,
  getDocFromServer,
  getDocsFromServer,
} from "firebase/firestore";
import { db } from "../firebase";
import { sendNotificationToUser } from "../utils/notifications";

import { planUndraft, subscriptionProductLimit } from "../utils/productPublishingPolicy";
import { undraftProducts } from "../utils/undraftProducts";

const ADMIN_UID = "HFhMEeJg7GdNCl4atA2YJTlAKsF2";
const ADMIN_ALIAS = "Admin";
const ADMIN_EMAIL = "no-reply@yourapp.com";

/* ---------- utils ---------- */
function normalizePlan(u) {
  const raw =
    u.subscriptionTier ??
    u.plan ??
    u.subscriptionPlan ??
    u.subscription?.plan ??
    u.subscriptionEntitlementId ??
    "";

  const s = String(raw).toLowerCase().replace(/\s+/g, "_").replace("-", "_");
  if (s.includes("premium_plus") || s.includes("premiumplus"))
    return "premium_plus";
  if (s.includes("premium")) return "premium";
  if (s.includes("pro")) return "pro";
  return "free";
}

function PlanBadge({ plan }) {
  const styles =
    {
      premium_plus: "bg-purple-600 text-white",
      premium: "bg-yellow-500 text-black",
      pro: "bg-blue-600 text-white",
      free: "bg-gray-300 text-gray-800",
    }[plan] || "bg-gray-300 text-gray-800";

  const label =
    {
      premium_plus: "Premium+",
      premium: "Premium",
      pro: "Pro",
      free: "Free",
    }[plan] || plan;

  return (
    <span
      className={`inline-block text-[11px] px-2 py-0.5 rounded-full ${styles}`}
    >
      {label}
    </span>
  );
}

async function deleteQueryBatch(q, batchSize = 200) {
  const snap = await getDocs(q);
  if (snap.empty) return;
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  if (snap.size >= batchSize) {
    return deleteQueryBatch(q, batchSize);
  }
}

export default function UserManagement() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyUid, setBusyUid] = useState(null);
  const [undraftingUid, setUndraftingUid] = useState(null);
  const [productActionResult, setProductActionResult] = useState(null);
  const [search, setSearch] = useState("");

  const [planFilter, setPlanFilter] = useState("all");

  // chat panel
  const [chatUserId, setChatUserId] = useState(null);
  const [chatThreads, setChatThreads] = useState([]);
  const [activeChatId, setActiveChatId] = useState(null);

  // notification modal
  const [showNotifModal, setShowNotifModal] = useState(false);
  const [notifUserId, setNotifUserId] = useState(null);
  const [notifTitle, setNotifTitle] = useState("");
  const [notifBody, setNotifBody] = useState("");

  // message modal
  const [showMsgModal, setShowMsgModal] = useState(false);
  const [msgUserId, setMsgUserId] = useState(null);
  const [msgText, setMsgText] = useState("");

  /* ───────── load users ───────── */
  useEffect(() => {
    const unsub = onSnapshot(collection(db, "users"), (snap) => {
      const list = snap.docs.map((d) => {
        const data = { ...d.data(), uid: d.id };
        return { ...data, __plan: normalizePlan(data) };
      });
      setUsers(list);
      setLoading(false);
    });
    return unsub;
  }, []);

  /* ───────── load chat threads (NEW SYSTEM) ───────── */
  useEffect(() => {
    if (!chatUserId) {
      setChatThreads([]);
      setActiveChatId(null);
      return;
    }

    // ✅ NEW: users/{uid}/threads as source of truth
    const qThreads = query(
      collection(db, "users", chatUserId, "threads"),
      orderBy("lastMessageAt", "desc"),
    );

    const unsub = onSnapshot(qThreads, (snap) => {
      const threads = snap.docs.map((d) => {
        const data = d.data();

        // Try common fields used by your app
        const roomId = data.roomId ?? d.id;
        const otherUserId =
          data.otherUserId ?? data.partnerId ?? data.otherUid ?? "—";

        const lastMessage =
          data.lastMessageText ?? data.lastMessage ?? data.preview ?? "";

        return { id: roomId, otherUserId, lastMessage };
      });

      setChatThreads(threads);
      setActiveChatId(threads[0]?.id ?? null);
    });

    return unsub;
  }, [chatUserId]);

  /* ───────── send a chat message (NEW SYSTEM) ───────── */
  const sendChat = async (toUserId, text) => {
    const roomId = [ADMIN_UID, toUserId].sort().join("_");
    const roomRef = doc(db, "chat_rooms", roomId);

    // 1) add message (keep this so ChatViewer keeps working)
    const msgRef = await addDoc(
      collection(db, "chat_rooms", roomId, "messages"),
      {
        senderID: ADMIN_UID,
        senderName: ADMIN_ALIAS,
        senderEmail: ADMIN_EMAIL,
        receiverID: toUserId,
        message: text,
        timestamp: serverTimestamp(),
        read: false,
      },
    );

    // 2) OPTIONAL legacy room meta (keeps older logic compatible)
    const snap = await getDoc(roomRef);
    if (snap.exists()) {
      await updateDoc(roomRef, {
        lastMessage: text,
        lastMessageTime: serverTimestamp(),
        [`unreadCount.${toUserId}`]: increment(1),
      });
    } else {
      await setDoc(roomRef, {
        createdAt: serverTimestamp(),
        userIds: [ADMIN_UID, toUserId],
        lastMessage: text,
        lastMessageTime: serverTimestamp(),
        unreadCount: { [ADMIN_UID]: 0, [toUserId]: 1 },
      });
    }

    // 3) ✅ NEW: update threads for BOTH users (this is what your Flutter Inbox uses)
    const now = serverTimestamp();
    const lastMessageId = msgRef.id;

    // receiver thread doc
    await setDoc(
      doc(db, "users", toUserId, "threads", roomId),
      {
        roomId,
        otherUserId: ADMIN_UID,
        lastMessageId,
        lastMessageText: text,
        lastMessageAt: now,
        lastMessageSenderId: ADMIN_UID,
        unreadCount: increment(1),
        updatedAt: now,
      },
      { merge: true },
    );

    // admin thread doc
    await setDoc(
      doc(db, "users", ADMIN_UID, "threads", roomId),
      {
        roomId,
        otherUserId: toUserId,
        lastMessageId,
        lastMessageText: text,
        lastMessageAt: now,
        lastMessageSenderId: ADMIN_UID,
        unreadCount: 0, // admin sent it
        updatedAt: now,
      },
      { merge: true },
    );

    // 4) push notification via your server
    await sendNotificationToUser({
      userId: toUserId,
      type: "message",
      title: "New message from Admin",
      body: text,
      roomId,
      senderId: ADMIN_UID,
    });
  };

  /* ───────── undraft a user's products ───────── */
  const undraftAllProducts = async (user) => {
    if (undraftingUid || busyUid) return;

    setUndraftingUid(user.uid);
    setProductActionResult(null);
    let updatedCount = 0;
    const label = user.displayName || user.email || user.uid;

    try {
      const freshUser = await getDocFromServer(doc(db, "users", user.uid));
      if (!freshUser.exists() || !subscriptionProductLimit(freshUser.data())) {
        setProductActionResult({ error: true, text: "Only users with an active subscription can undraft products." });
        return;
      }
      const snap = await getDocsFromServer(
        query(collection(db, "products"), where("sellerId", "==", user.uid)),
      );
      const products = snap.docs.map(p => ({ ...p.data(), id: p.id }));
      const plan = planUndraft(freshUser.data(), products);
      const draftCount = plan.selected.length + plan.skipped;
      if (draftCount === 0) {
        setProductActionResult({ text: `No draft products found for ${label}.` });
        return;
      }
      if (plan.selected.length === 0) {
        setProductActionResult({ error: true, text: `${label} has ${plan.active} active products and a subscription limit of ${plan.limit}. No listing slots remain; all products were left as drafts.` });
        return;
      }
      if (!window.confirm(
        `Undraft ${plan.selected.length} of ${draftCount} draft products for ${label} (${user.uid})? Current active listings: ${plan.active}/${plan.limit}. ${plan.skipped} will stay as drafts due to the subscription limit. Original upload dates will be preserved; sold and hidden statuses will stay the same.`,
      )) return;

      await undraftProducts(db, user.uid, plan.selected.map(p => p.id), count => {
        updatedCount = count;
      });
      setProductActionResult({
        text: `Undrafted ${updatedCount} products for ${label}. ${draftCount - updatedCount} were not undrafted. Subscription limits were rechecked before each batch.`,
      });
    } catch (err) {
      console.error("Failed to undraft products", err);
      setProductActionResult({
        error: true,
        text: `Could not undraft all products for ${label}. ${updatedCount} products were undrafted before the error. Check the subscription and remaining allowance before trying again.`,
      });
    } finally {
      setUndraftingUid(null);
    }
  };

  /* ───────── delete user & related ───────── */
  const deleteUserCompletely = async (uid) => {
    if (undraftingUid || busyUid) return;
    if (
      !window.confirm(
        "Permanently delete user, their products, favorites, chats & messages?",
      )
    )
      return;

    setBusyUid(uid);

    // products
    await deleteQueryBatch(
      query(collection(db, "products"), where("sellerId", "==", uid)),
    );

    // favorites
    await deleteDoc(doc(db, "favorites", uid)).catch(() => {});

    // ✅ NEW: delete user threads
    await deleteQueryBatch(collection(db, "users", uid, "threads")).catch(
      () => {},
    );

    // chat rooms (legacy)
    const rooms = await getDocs(
      query(
        collection(db, "chat_rooms"),
        where("userIds", "array-contains", uid),
      ),
    );
    for (const r of rooms.docs) {
      await deleteQueryBatch(collection(db, "chat_rooms", r.id, "messages"));
      await deleteDoc(r.ref);
    }

    // user doc
    await deleteDoc(doc(db, "users", uid));

    setBusyUid(null);
    alert("User & related data deleted.");
  };

  /* ───────── warning counter ───────── */
  const addWarning = (uid) => {
    updateDoc(doc(db, "users", uid), {
      warnings: (users.find((u) => u.uid === uid)?.warnings || 0) + 1,
    });
  };

  /* ───────── open/close modals ───────── */
  const openNotifModal = (uid) => {
    setNotifUserId(uid);
    setNotifTitle("");
    setNotifBody("");
    setShowNotifModal(true);
  };
  const openMsgModal = (uid) => {
    setMsgUserId(uid);
    setMsgText("");
    setShowMsgModal(true);
  };
  const closeNotif = () => setShowNotifModal(false);
  const closeMsg = () => setShowMsgModal(false);

  /* ───────── handle send ───────── */
  const handleSendNotif = async () => {
    if (!notifTitle.trim() || !notifBody.trim()) return;
    await sendNotificationToUser({
      userId: notifUserId,
      type: "generic",
      title: notifTitle.trim(),
      body: notifBody.trim(),
    });
    setShowNotifModal(false);
    alert("Notification sent.");
  };
  const handleSendMsg = async () => {
    if (!msgText.trim()) return;
    await sendChat(msgUserId, msgText.trim());
    setShowMsgModal(false);
    alert("Message sent.");
  };

  /* ───────── counts & filters ───────── */
  const counts = users.reduce(
    (acc, u) => {
      acc.all++;
      acc[u.__plan] = (acc[u.__plan] || 0) + 1;
      return acc;
    },
    { all: 0, premium_plus: 0, premium: 0, pro: 0, free: 0 },
  );

  const term = search.trim().toLowerCase();

  let filtered = term
    ? users.filter(
        (u) =>
          u.uid.toLowerCase().includes(term) ||
          u.email?.toLowerCase().includes(term) ||
          u.displayName?.toLowerCase().includes(term) ||
          normalizePlan(u).includes(term),
      )
    : users;

  if (planFilter !== "all") {
    filtered = filtered.filter((u) => u.__plan === planFilter);
  }

  if (loading) return <p className="p-6">Loading users…</p>;

  return (
    <div className="relative">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by UID, name, email, or plan…"
          className="border rounded-sm px-3 py-2 w-full sm:max-w-sm"
        />

        <div className="flex flex-wrap gap-2">
          {[
            { key: "all", label: `All (${counts.all})` },
            { key: "premium_plus", label: `Premium+ (${counts.premium_plus})` },
            { key: "premium", label: `Premium (${counts.premium})` },
            { key: "pro", label: `Pro (${counts.pro})` },
            { key: "free", label: `Free (${counts.free})` },
          ].map((opt) => (
            <button
              key={opt.key}
              onClick={() => setPlanFilter(opt.key)}
              className={`px-3 py-1 rounded-full text-xs border ${
                planFilter === opt.key
                  ? "bg-gray-900 text-white border-gray-900"
                  : "bg-white text-gray-700 hover:bg-gray-50"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {productActionResult && (
        <p
          role={productActionResult.error ? "alert" : "status"}
          className={`mb-4 text-sm ${productActionResult.error ? "text-red-600" : "text-green-700"}`}
        >
          {productActionResult.text}
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-left">
          <thead>
            <tr className="bg-gray-100 text-sm">
              <th className="border px-3 py-2">UID</th>
              <th className="border px-3 py-2">Name</th>
              <th className="border px-3 py-2">Email</th>
              <th className="border px-3 py-2">Plan</th>
              <th className="border px-3 py-2">Warnings</th>
              <th className="border px-3 py-2">Data</th>
              <th className="border px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.uid} className="align-top">
                <td className="border px-3 py-2 text-xs">{u.uid}</td>
                <td className="border px-3 py-2 text-xs">
                  {u.displayName || "—"}
                </td>
                <td className="border px-3 py-2 text-xs">{u.email}</td>

                <td className="border px-3 py-2">
                  <PlanBadge plan={u.__plan} />
                </td>

                <td className="border px-3 py-2 text-center">
                  {u.warnings ?? 0}
                  <button
                    onClick={() => addWarning(u.uid)}
                    className="ml-2 text-[11px] px-1 py-0.5 bg-yellow-400 rounded-sm"
                  >
                    +1
                  </button>
                </td>

                <td className="border px-3 py-2 text-xs max-w-sm">
                  <pre className="whitespace-pre-wrap break-words">
                    {JSON.stringify(u, null, 2)}
                  </pre>
                </td>

                <td className="border px-3 py-2 space-y-1">
                  <button
                    onClick={() => openNotifModal(u.uid)}
                    className="block w-full px-2 py-1 bg-indigo-500 text-white rounded-sm text-xs"
                  >
                    Send Notification
                  </button>
                  <button
                    onClick={() => openMsgModal(u.uid)}
                    className="block w-full px-2 py-1 bg-blue-500 text-white rounded-sm text-xs"
                  >
                    Send Message
                  </button>
                  <button
                    onClick={() => setChatUserId(u.uid)}
                    className="block w-full px-2 py-1 bg-gray-700 text-white rounded-sm text-xs"
                  >
                    View Chats
                  </button>
                  <button
                    onClick={() => undraftAllProducts(u)}
                    disabled={Boolean(undraftingUid || busyUid) || !subscriptionProductLimit(u)}
                    title={subscriptionProductLimit(u) ? "Undraft products up to the subscription limit" : "Requires an active subscription"}
                    className="block w-full px-2 py-1 bg-emerald-600 text-white rounded-sm text-xs disabled:opacity-60"
                  >
                    {undraftingUid === u.uid ? "Undrafting…" : "Undraft All Products"}
                  </button>
                  <button
                    onClick={() => deleteUserCompletely(u.uid)}
                    disabled={Boolean(busyUid || undraftingUid)}
                    className="block w-full px-2 py-1 bg-red-600 text-white rounded-sm text-xs disabled:opacity-60"
                  >
                    {busyUid === u.uid ? "Deleting…" : "Delete User"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* chat panel */}
      {chatUserId && (
        <div className="mt-8">
          <div className="flex justify-between mb-2">
            <h2 className="text-xl font-semibold">Chats for {chatUserId}</h2>
            <button
              onClick={() => setChatUserId(null)}
              className="text-xs text-gray-500 hover:underline"
            >
              Close
            </button>
          </div>
          <div className="flex border rounded-sm h-80 overflow-hidden">
            <aside className="w-1/3 border-r overflow-y-auto">
              {chatThreads.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setActiveChatId(t.id)}
                  className={`w-full text-left px-4 py-2 hover:bg-gray-100 ${
                    activeChatId === t.id ? "bg-gray-200" : ""
                  }`}
                >
                  <p className="font-medium">{t.otherUserId}</p>
                  <p className="text-xs text-gray-500 truncate">
                    {t.lastMessage}
                  </p>
                </button>
              ))}
            </aside>
            <div className="flex-1">
              {activeChatId ? (
                <ChatViewer chatId={activeChatId} />
              ) : (
                <p className="p-4 text-sm text-gray-500">No chats selected.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Notification Modal */}
      {showNotifModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg shadow-lg w-full max-w-md p-6">
            <h2 className="text-lg font-semibold mb-4">Send Notification</h2>
            <input
              value={notifTitle}
              onChange={(e) => setNotifTitle(e.target.value)}
              placeholder="Title"
              className="w-full border rounded-sm p-2 mb-3"
            />
            <textarea
              rows={4}
              value={notifBody}
              onChange={(e) => setNotifBody(e.target.value)}
              placeholder="Message"
              className="w-full border rounded-sm p-2 mb-4 resize-y"
            />
            <div className="flex justify-end space-x-2">
              <button
                onClick={closeNotif}
                className="px-4 py-2 bg-gray-300 rounded-sm hover:bg-gray-400"
              >
                Cancel
              </button>
              <button
                onClick={handleSendNotif}
                disabled={!notifTitle.trim() || !notifBody.trim()}
                className="px-4 py-2 bg-indigo-600 text-white rounded-sm disabled:opacity-50"
              >
                Send
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Message Modal */}
      {showMsgModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg shadow-lg w-full max-w-md p-6">
            <h2 className="text-lg font-semibold mb-4">Send Message</h2>
            <textarea
              rows={6}
              value={msgText}
              onChange={(e) => setMsgText(e.target.value)}
              placeholder="Type your chat message…"
              className="w-full border rounded-sm p-2 mb-4 resize-y"
            />
            <div className="flex justify-end space-x-2">
              <button
                onClick={closeMsg}
                className="px-4 py-2 bg-gray-300 rounded-sm hover:bg-gray-400"
              >
                Cancel
              </button>
              <button
                onClick={handleSendMsg}
                disabled={!msgText.trim()}
                className="px-4 py-2 bg-blue-600 text-white rounded-sm disabled:opacity-50"
              >
                Send
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Read-only viewer for a single chat room’s messages */
function ChatViewer({ chatId }) {
  const [msgs, setMsgs] = useState([]);
  const bottomRef = useRef(null);

  useEffect(() => {
    if (!chatId) return;
    const q = query(
      collection(db, "chat_rooms", chatId, "messages"),
      orderBy("timestamp", "asc"),
    );
    const unsub = onSnapshot(q, (snap) =>
      setMsgs(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    );
    return unsub;
  }, [chatId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs]);

  return (
    <div className="h-full overflow-y-auto p-4 space-y-3 bg-white">
      {msgs.map((m) => (
        <div key={m.id} className="text-xs">
          <span className="font-medium">{m.senderID}:</span> {m.message}
        </div>
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
