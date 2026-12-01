# Thrifta Admin Dashboard

Data access monitoring and emergency lockdown setup:
[SECURITY_MONITORING.md](SECURITY_MONITORING.md). These features require deployed
Firebase Functions, rules and a Cloud Audit Logs sink; a frontend build alone
does not activate monitoring.

A minimal React + Vite + Tailwind dashboard that connects to Firebase and shows:

* Total number of users  
* Users with `thrifta_pro`, `thrifta_premium`, `thrifta_premium_plus` entitlements  
* Total products listed  
* Products where `sold === true`

## Quick Start

Use Node.js 24.12 or newer for dashboard tooling and Firebase rules tests, as
required by the latest Firebase client SDK. Firebase Functions deploy with the
Node.js 22 runtime; their production dependencies support Node.js 22.

```bash
git clone <your‑repo‑url>
cd thrifta-dashboard
npm install
cp .env.example .env   # add your Firebase keys
npm run dev
```

## Assumptions

* Firestore collection **users** has a string field `entitlement`.
* Firestore collection **products** has a boolean field `sold`.

Feel free to tweak the queries in `src/App.jsx` if your schema differs.
