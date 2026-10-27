import { readFile } from "node:fs/promises";
import { after, before, beforeEach, test } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from "firebase/firestore";

let env;
let admin, ordinary, anonymous, unverified;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-thrifta-security",
    firestore: { rules: await readFile(new URL("../../firestore.rules", import.meta.url), "utf8") },
  });
  admin = env.authenticatedContext("admin", { admin: true, email_verified: true }).firestore();
  ordinary = env.authenticatedContext("user", { email_verified: true }).firestore();
  unverified = env.authenticatedContext("admin", { admin: true, email_verified: false }).firestore();
  anonymous = env.unauthenticatedContext().firestore();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, "products/item"), { sellerId: "user" });
    await setDoc(doc(db, "users/user/threads/thread"), { message: "private" });
    await setDoc(doc(db, "security_events/event"), { outcome: "denied" });
  });
});
after(async () => { await env?.cleanup(); });

test("only verified server admins may read protected data", async () => {
  for (const name of ["security_events", "security_actions", "security_control", "security_monitor"]) {
    await assertSucceeds(getDocs(collection(admin, name)));
    for (const db of [ordinary, anonymous, unverified]) await assertFails(getDocs(collection(db, name)));
  }
});
test("all clients including admins cannot forge/delete monitoring data or change control", async () => {
  for (const name of ["security_events", "security_actions", "security_control", "security_monitor"]) {
    for (const db of [ordinary, anonymous, admin]) {
      await assertFails(setDoc(doc(db, `${name}/event`), { enabled: false }));
      await assertFails(deleteDoc(doc(db, `${name}/event`)));
      await assertFails(setDoc(doc(db, `${name}/event/nested/item`), { enabled: false }));
    }
  }
});
test("lockdown denies ordinary top-level and nested reads/writes while admins retain access", async () => {
  await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), "security_control/access"), { enabled: true }));
  for (const path of ["products/item", "users/user/threads/thread"]) {
    for (const db of [ordinary, anonymous, unverified]) {
      await assertFails(getDoc(doc(db, path)));
      await assertFails(setDoc(doc(db, path), { value: true }));
    }
    await assertSucceeds(getDoc(doc(admin, path)));
    await assertSucceeds(setDoc(doc(admin, path), { value: true }));
  }
});
test("normal policy is restored after lockdown is disabled", async () => {
  await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), "security_control/access"), { enabled: false }));
  await assertSucceeds(getDoc(doc(anonymous, "products/item")));
  await assertSucceeds(setDoc(doc(ordinary, "products/item"), { sellerId: "user" }));
  await assertFails(setDoc(doc(anonymous, "products/item"), { sellerId: "attacker" }));
});
test("malformed existing control fails closed for ordinary users", async () => {
  await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), "security_control/access"), {}));
  await assertFails(getDoc(doc(ordinary, "products/item")));
  await assertFails(getDoc(doc(anonymous, "products/item")));
  await assertSucceeds(getDoc(doc(admin, "products/item")));
});
test("legacy normal behavior remains until lockdown configured; MFA stays owner-only", async () => {
  await assertSucceeds(getDoc(doc(anonymous, "products/item")));
  await assertSucceeds(setDoc(doc(ordinary, "admin_mfa/user"), { secret: "test" }));
  await assertFails(getDoc(doc(admin, "admin_mfa/user")));
  await assertFails(getDoc(doc(anonymous, "admin_mfa/user")));
  await assertFails(setDoc(doc(ordinary, "admin_mfa/admin"), { secret: "attacker" }));
});
