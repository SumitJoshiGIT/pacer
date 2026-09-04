// 'leader_clarification' added for leader orchestration (apps/api/src/leader/,
// docs Chapter 18) — plain FYI like 'info', no inline action attached; the
// leader module's own PATCH endpoint handles answering, not this row.
export type NotificationType = 'info' | 'invitation' | 'leader_clarification';

// Populated only on 'invitation'-type notifications (findAll's LEFT JOIN to
// invitations) — lets the inbox render Accept/Decline inline, and reflect
// the invitation's current status, without a second fetch per row.
export interface NotificationInvitationSummary {
  id: string;
  scope: 'org' | 'project';
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
  orgId: string;
  projectId?: string;
  role: string;
}

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  createdAt?: string;
  invitation?: NotificationInvitationSummary;
}
