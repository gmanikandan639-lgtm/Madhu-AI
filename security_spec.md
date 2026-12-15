# Firestore Security Specification — Madhu Assistant

## 1. Data Invariants
1. **Owner-Isolated Profiles & PII**: A user may read/write only their own `/users/{userId}` and `/users/{userId}/private/{docId}` documents (verified via `request.auth.uid == userId` and `email_verified == true`), unless the caller is an admin.
2. **Master Gate on Chat Messages**: A message in `/chats/{chatId}/messages/{messageId}` cannot be read or written unless the parent `/chats/{chatId}` exists and belongs to `request.auth.uid` (or caller is admin).
3. **Strict Schema & Key Whitelisting**: Every document creation requires exact required keys and forbids extra shadow keys via `keys().hasAll(...)` + `keys().hasOnly(...)`. Every update uses `affectedKeys().hasOnly(...)` + full entity validation.
4. **Immutable Ownership & Temporal Integrity**: `uid`, `userId`, `id`, `chatId`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
5. **Admin Isolation**: Only verified admins (`gmanikandan639@gmail.com` with `email_verified == true` or `/admins/$(uid)` doc) may write `/appConfig/{configId}` or `/admins/{userId}`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Chat Create**: `{ id: "c1", userId: "victim", title: "x" }` with `auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: `{ uid: "u1", displayName: "Bob" }` with `email_verified: false` -> `PERMISSION_DENIED`.
3. **Identity Spoofing on Chat Create**: Authenticated as `attacker`, creating `/chats/c1` with `userId: "victim"` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection on User Create**: Creating `/users/u1` with `{ ..., isAdmin: true }` -> `PERMISSION_DENIED`.
5. **ID Poisoning**: Creating `/chats/invalid$$id!!` or 1.5KB path ID -> `PERMISSION_DENIED`.
6. **Cross-User PII Read**: Authenticated as `userA`, reading `/users/userB/private/info` -> `PERMISSION_DENIED`.
7. **Orphaned Message Write**: Creating `/chats/nonexistent/messages/m1` -> `PERMISSION_DENIED`.
8. **Cross-User Message Injection**: Authenticated as `userA`, writing to `/chats/userB_chat/messages/m1` -> `PERMISSION_DENIED`.
9. **Blanket List Scraping**: Listing `/chats` without `where('userId', '==', auth.uid)` -> `PERMISSION_DENIED`.
10. **Client-Spoofed Timestamp**: Creating `/chats/c1` with `createdAt: Timestamp.fromDate(new Date(2020, 1, 1))` -> `PERMISSION_DENIED`.
11. **Non-Admin Config Tampering**: Authenticated non-admin updating `/appConfig/limits` to `{ dailyFreeLimit: 999999 }` -> `PERMISSION_DENIED`.
12. **Value Poisoning on Update**: Updating `/chats/c1` `title` with a 500-char string or boolean -> `PERMISSION_DENIED`.
