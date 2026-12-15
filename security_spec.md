# Firestore Security Specification — Madhu AI Assistant

## 1. Data Invariants
1. **Mandatory Authentication (No Guest/Anonymous Access)**: All reads and writes require a non-anonymous authenticated Firebase user (`request.auth != null && request.auth.token.firebase.sign_in_provider != 'anonymous'`).
2. **Owner-Isolated Profiles & Self-Elevation Prevention**: Users may read and update only their own `/users/{userId}` document. On creation, `role` MUST be `'user'` and `accountStatus` MUST be `'active'`. Users CANNOT modify `uid`, `role`, `accountStatus`, `provider`, `createdAt`, or `email` (unless matching verified token email).
3. **Strict User Subcollection Isolation (`users/{userId}/chats`, `messages`, `documents`, `private`, `feedback`)**: Every chat, message, document, feedback, and usage record is isolated under `users/{userId}/...`, guarded by a Master Gate verifying the parent `/users/{userId}` document exists, belongs to `request.auth.uid`, and has `accountStatus == 'active'`.
4. **Master Gate on Chat Messages**: A message in `/users/{userId}/chats/{chatId}/messages/{messageId}` cannot be read or written unless parent `/users/{userId}/chats/{chatId}` exists and belongs to `userId`.
5. **No Email-Based Auto-Admin Backdoors**: Admin privileges in Firestore rules are granted ONLY by explicit `/admins/{uid}` presence verified by `email_verified == true`, never by matching a hardcoded registration email string. Server-enforced admin actions use verified Firebase ID tokens + server-side admin bootstrap/authorization.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Profile Read/Write**: Reading `/users/u1` with `auth == null` -> `PERMISSION_DENIED`.
2. **Anonymous User Bypass**: Creating `/users/anon1` with `sign_in_provider == 'anonymous'` -> `PERMISSION_DENIED`.
3. **Self-Assigned Admin Role on Registration**: Creating `/users/u1` with `{ ..., role: "admin" }` -> `PERMISSION_DENIED`.
4. **Role Escalation on Profile Update**: Updating `/users/u1` with `{ role: "admin" }` -> `PERMISSION_DENIED`.
5. **Self-Reactivation of Deactivated Account**: Deactivated user updating `/users/u1` with `{ accountStatus: "active" }` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection on Profile Create**: Creating `/users/u1` with `{ ..., isAdmin: true }` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: Creating `/users/u1/chats/invalid$$id!!` or 1.5KB path ID -> `PERMISSION_DENIED`.
8. **User A Accessing User B Profile or Chats**: Authenticated as `userA`, reading/listing `/users/userB` or `/users/userB/chats` -> `PERMISSION_DENIED`.
9. **User A Accessing User B Documents**: Authenticated as `userA`, reading/writing `/users/userB/documents/d1` -> `PERMISSION_DENIED`.
10. **Orphaned Message Write**: Creating `/users/u1/chats/nonexistent/messages/m1` -> `PERMISSION_DENIED`.
11. **Non-Admin AppConfig Tampering**: Non-admin updating `/appConfig/limits` -> `PERMISSION_DENIED`.
12. **Client-Spoofed Timestamp**: Creating `/users/u1/chats/c1` with custom past `createdAt` -> `PERMISSION_DENIED`.
