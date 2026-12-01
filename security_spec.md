# Firestore Security Specification — CA Final Doubt Community

## Data Invariants
1. **No Public PII**: Doubt and reply documents never store `email`, `phone`, or `address`. Only `authorId` (Firebase UID) and `authorName` (display name, max 80 chars) are persisted.
2. **Verified Identity for All Writes**: All creates, updates, and deletes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps**: `authorId`, `doubtId`, `visibility`, and `createdAt` can never change after creation; `createdAt`/`updatedAt` must equal `request.time`.
4. **Master Gate on Replies**: A reply under `/doubts/{doubtId}/replies/{replyId}` can only be created if the parent `/doubts/{doubtId}` document exists and has `status == 'open'` (unless `isAdmin()`).
5. **Atomic Reply Counter Sync**: Incrementing `replyCount` on `/doubts/{doubtId}` by a non-author is allowed ONLY when `replyCount == existing.replyCount + 1`, `lastReplyId` is a valid ID, and `existsAfter(/databases/$(database)/documents/doubts/$(doubtId)/replies/$(incoming.lastReplyId))` is true in the same batch.
6. **Terminal State Lock**: Once a doubt's `status` becomes `'resolved'`, non-admin users cannot edit it or reopen it.
7. **Admin-Only Verification**: Students must create replies with `isVerifiedAnswer == false` and cannot toggle `isVerifiedAnswer`; only verified admin (`anshj0762@gmail.com` or `/admins/{uid}`) may mark an answer verified or moderate posts.

## The "Dirty Dozen" Adversarial Payloads (Must All Be Denied)
1. **Unauthenticated Create**: Creating a doubt with `request.auth == null`.
2. **Unverified Email Admin Spoof**: Sending `request.auth.token.email == 'anshj0762@gmail.com'` with `email_verified: false` to delete another user's doubt.
3. **Identity Spoofing**: Creating a doubt where `authorId != request.auth.uid`.
4. **Shadow / Ghost Field Injection**: Creating or updating a doubt with an extra key `isOfficial: true` or `email: 'leak@test.com'`.
5. **Client Timestamp Forgery**: Creating a doubt with `createdAt` set to a past client timestamp instead of `request.time`.
6. **Resource Poisoning (Oversized ID / Body)**: Using a 200-char invalid `doubtId` (`bad/id!`) or a 10,000-char `body` exceeding `maxLength: 4000`.
7. **Non-Author Content Tampering**: User B trying to edit `title` or `body` of User A's doubt.
8. **Fake Reply Count Inflation**: User B trying to increment `replyCount` on User A's doubt WITHOUT atomically creating the corresponding reply document (`existsAfter` fails).
9. **Terminal State Bypass**: Author trying to reopen a `'resolved'` doubt back to `'open'` or edit its `body`.
10. **Self-Verified Answer Escalation**: Student creating a reply with `isVerifiedAnswer: true` or updating their own reply to `isVerifiedAnswer: true`.
11. **Orphaned / Closed-Thread Reply**: Creating a reply under a non-existent `doubtId` or a `doubtId` whose `status == 'resolved'`.
12. **Admin Collection Escalation**: Student trying to write `/admins/{theirUid}` with `{ role: 'admin' }`.
