export type ClarificationStatus = 'pending' | 'answered' | 'expired';

export interface LeaderInstanceSummary {
  projectId: string;
  leaderInstanceId: string | null;
}

export interface ClarificationRequest {
  id: string;
  projectId: string;
  leaderInstanceId: string;
  targetInstanceId: string | null;
  targetUserId: string | null;
  subjectTaskId: string | null;
  question: string;
  status: ClarificationStatus;
  answer: string | null;
  createdAt: string;
  answeredAt: string | null;
}
