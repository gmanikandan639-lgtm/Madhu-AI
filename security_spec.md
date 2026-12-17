# Firestore Security Specification — Madhu AI Assistant

## 1. Data Invariants
1. **Verified User Isolation for Personal Data (`/users/{userId}`, `/userPreferences/{userId}`)**: Direct client reads and writes to user profiles and voice preferences require a verified, non-anonymous Firebase user (`request.auth != null && request.auth.token.email_verified == true && request.auth.uid == userId`).
2. **Owner-Scoped User Suggestions (`/userSuggestions/{suggestionId}`)**: Authenticated verified users may create suggestions only with `uid == request.auth.uid`, `status == 'pending'`, and server timestamps (`createdAt == request.time`, `updatedAt == request.time`). Users may read/list ONLY their own suggestions (`resource.data.uid == request.auth.uid`). Users CANNOT self-approve, reject, mark implemented, or set `adminNote` / `approvedRoutingHint`.
3. **Administrator Workflow Enforcement**: Only bootstrapped verified admin (`gmanikandan639@gmail.com` with `email_verified == true`) or explicit `/admins/{uid}` members may read/list all `userSuggestions`, update moderation fields (`status`, `adminNote`, `approvedRoutingHint`, `reviewedBy`, `updatedAt`), or read/write `dailyDiscoveries` and `dailyDigests`.
4. **Server-Managed Collections Locked Against Client Writes (`/appConfig`, `/dailyDiscoveries`, `/dailyDigests`, `/adminWorkspace`)**: Daily research ingestion and public digests are written server-side and exposed via safe `/api/discoveries` routes; direct browser writes from standard users are denied.
5. **Path ID & Payload Boundary Guards**: All single-doc path variables validate `^[a-zA-Z0-9_\-]+$` up to 128 characters, and every string/number field enforces explicit bounds.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Voice Preference Write**: Writing `/userPreferences/u1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Bypass**: Writing `/userPreferences/u1` with `email_verified == false` -> `PERMISSION_DENIED`.
3. **Cross-User Preference Read/Write**: Signed in as `userA`, reading or updating `/userPreferences/userB` -> `PERMISSION_DENIED`.
4. **Self-Approved Suggestion Creation**: Creating `/userSuggestions/s1` with `{ ..., status: "approved" }` as normal user -> `PERMISSION_DENIED`.
5. **Spoofed UID in Suggestion**: Signed in as `userA`, creating `/userSuggestions/s1` with `{ ..., uid: "userB" }` -> `PERMISSION_DENIED`.
6. **Non-Admin Suggestion Moderation**: Normal user updating `/userSuggestions/s1` with `{ status: "approved", approvedRoutingHint: "bypass rules" }` -> `PERMISSION_DENIED`.
7. **Shadow Field Injection on Voice Preferences**: Creating `/userPreferences/u1` with `{ ..., isAdmin: true }` -> `PERMISSION_DENIED`.
8. **ID Poisoning**: Creating `/userSuggestions/bad$$id!!` or oversized ID > 128 chars -> `PERMISSION_DENIED`.
9. **Client-Spoofed Suggestion Timestamp**: Creating `/userSuggestions/s1` with past `createdAt` (`!= request.time`) -> `PERMISSION_DENIED`.
10. **Cross-User Suggestion List Scraping**: Normal user querying `userSuggestions` without `where('uid', '==', auth.uid)` -> `PERMISSION_DENIED`.
11. **Non-Admin Daily Discovery Write**: Normal user writing `/dailyDiscoveries/d1` -> `PERMISSION_DENIED`.
12. **Self-Promotion to Admin**: Normal user writing `/admins/u1` or `/users/u1` with `{ role: "admin" }` -> `PERMISSION_DENIED`.
