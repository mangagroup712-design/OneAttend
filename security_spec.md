# Security Specification & Threat Model (`security_spec.md`)

## 1. Data Invariants
1. **Verified Identity Only**: Every read and write requires `request.auth != null && request.auth.token.email_verified == true`.
2. **Group Membership Gate**: Only verified members of `/groups/{groupId}/members/{uid}` can read group metadata, view active sessions, or record QR attendance.
3. **Owner-Only Governance**: Only `/groups/{groupId}.ownerId` can invite members, revoke invites, remove members, create/rotate/close QR sessions, mark `excused`/`absent` records, or transfer group ownership.
4. **Two-Factor Email Invitation Verification**: Accepting `/invites/{inviteId}` requires BOTH (a) signing in with Google whose verified email matches `invite.email` and (b) supplying `submittedCode` matching the owner-only secret in `/groups/{groupId}/inviteSecrets/{inviteId}`.
5. **Single Attendance Per Session + Live Token Validation**: Attendance document IDs are strictly `{sessionId}_{uid}`. Self check-in is only accepted when the session is `'active'`, `request.time <= session.tokenExpiresAt`, and `scannedToken` matches `activeToken` or `previousToken`.
6. **Atomic Ownership Transfer**: Transferring ownership atomically updates `groups/{groupId}.ownerId`, demotes the old owner's member doc to `'member'`, and promotes the target active member's doc to `'owner'`.
7. **PII Isolation & Zero-Get List Queries**: Students cannot list `/groups/{groupId}/members` to scrape peer emails; only the owner (`resource.data.groupOwnerId == request.auth.uid`) or the individual user (`resource.data.uid == request.auth.uid`) can query member/attendance records.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Email Spoof**: Request with `auth.token.email_verified == false` attempting to read `/invites` or create `/groups`. -> `PERMISSION_DENIED`
2. **Self-Assigned Owner on Group Join**: Student sets `role: 'owner'` in `/groups/{groupId}/members/{uid}` while accepting an invite. -> `PERMISSION_DENIED`
3. **Shadow Ghost Field Injection**: Payload includes extra key `isAdmin: true` or `bypassToken: true` on `/groups/{groupId}/attendance/{id}`. -> `PERMISSION_DENIED`
4. **Wrong Email Invite Hijack**: User A (`attacker@example.com`) tries to accept an invite issued to `member@example.com`. -> `PERMISSION_DENIED`
5. **Brute-Force Invite Without Secret Code**: Target student tries to accept invite with wrong or missing `submittedCode`. -> `PERMISSION_DENIED`
6. **Non-Member QR Scan**: Authenticated non-member attempts to create `/groups/{groupId}/attendance/{sessionId}_{uid}`. -> `PERMISSION_DENIED`
7. **Expired or Replayed QR Token**: Member submits attendance with a stale token after `tokenExpiresAt` or when session status is `'closed'`. -> `PERMISSION_DENIED`
8. **Duplicate / Spoofed Attendance ID**: Member writes attendance under `{sessionId}_{otherUid}` or random ID to forge someone else's attendance. -> `PERMISSION_DENIED`
9. **Self-Marked Excused Status**: Student attempts to self-create attendance with `status: 'excused'` or `method: 'owner_edit'`. -> `PERMISSION_DENIED`
10. **Non-Owner Ownership Transfer**: Regular member attempts to update `/groups/{groupId}.ownerId` to themselves. -> `PERMISSION_DENIED`
11. **Member Removal / Invite Creation by Non-Owner**: Regular member attempts to create `/invites/{id}` or delete `/groups/{groupId}/members/{otherUid}`. -> `PERMISSION_DENIED`
12. **Resource Poisoning / Timestamp Tampering**: Client sends a 5KB string in `title` or sets `scannedAt` to a backdated client timestamp (`!= request.time`). -> `PERMISSION_DENIED`
