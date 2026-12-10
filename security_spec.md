# SRMCOP ExamSuite — Firestore Security Specification

## 1. Roles & Authorization Model
- **Unauthenticated Users**: Zero read or write access to any Firestore collection (strict default-deny).
- **Sessional Committee (Admin)**: Authenticated user with verified email matching the bootstrapped Admin (`one.narayanan@gmail.com`) OR an existing document at `/admins/{request.auth.uid}`.
  - Full control over `/curriculumBatches`, `/subjects`, `/allocations`, `/settings`, and `/admins`.
  - Read access to all `/questions`, `/drafts`, `/submissions`, and `/users`.
  - Exclusive permission to reopen locked submitted papers (`status: 'submitted' -> 'reopened'`).
- **Faculty**: Authenticated user with verified email (`request.auth.token.email_verified == true`).
  - Read-only access to `/subjects`, `/curriculumBatches`, `/settings`, and their own `/allocations`.
  - Read & contribute to common departmental `/questions` (must bind `createdByUid == request.auth.uid` on create; only original author or Admin may edit/archive; any faculty may append their own submission reference to `usedInSubmissionIds` without mutating content/authorship).
  - Read/write ONLY their own `/drafts/{draftId}` (`ownerUid == request.auth.uid`) while `status != 'submitted'`. Cannot read, list, modify, or delete another faculty member's drafts.
  - Create immutable `/submissions/{submissionId}` bound to `ownerUid == request.auth.uid` and read ONLY their own submissions. Cannot edit, reopen, or delete submitted papers.

## 2. Data Invariants
1. **Identity & Ownership**: `ownerUid` on drafts/submissions and `createdByUid` on questions are immutable after creation.
2. **State Machine Lock**: Once a draft transitions to `status == 'submitted'`, faculty cannot write to it until Admin transitions `status` to `'reopened'`.
3. **Immutable Historical Submissions**: Faculty cannot update or delete `/submissions/{submissionId}`. Admin may only transition `status` (`submitted` -> `reopened` / `superseded`) and record reopen metadata without altering `paperSnapshot` or `version`.
4. **Payload Bounds**: Every string field and list field is bounded via `.size()` checks; strict `keys().hasOnly(...)` allowlists reject unexpected keys.
5. **No Self-Admin Escalation**: `/users/{uid}` update forbids changing `role`; `/admins/{uid}` is writable only by existing Admins.

## 3. Dirty Dozen Attack Payloads (Must All Be Denied)
1. Unauthenticated read of `/questions` or `/submissions`.
2. Faculty A attempting `get` or `list` on Faculty B's `/drafts/{draftB}`.
3. Faculty A attempting `update` or `delete` on Faculty B's `/drafts/{draftB}`.
4. Faculty attempting to edit a locked `/drafts/{draftA}` whose `status == 'submitted'`.
5. Faculty attempting to set `status = 'reopened'` on their own submitted paper or submission.
6. Faculty attempting to forge `ownerUid` to another UID when creating a draft or submission.
7. Faculty attempting to overwrite `createdByUid` or content of another faculty's `/questions/{qId}`.
8. Faculty attempting to write to `/subjects`, `/curriculumBatches`, `/allocations`, or `/settings`.
9. Faculty attempting to self-promote via `/users/{uid}` (`role: 'admin'`) or create `/admins/{uid}`.
10. Oversized payload injection (`text.size() > 50000` or `formattedHtml.size() > 120000`).
11. Extra/unexpected field injection on `/questions` or `/drafts` outside schema allowlist.
12. Invalid path ID injection (e.g., empty or overlong document ID).
