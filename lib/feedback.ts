export const feedbackStatuses = ['open', 'in_progress', 'resolved'] as const;
export type FeedbackStatus = (typeof feedbackStatuses)[number];

export function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return feedbackStatuses.some((status) => status === value);
}

export interface FeedbackItem {
  id: string;
  userId: string | null;
  userEmail: string | null;
  category: string;
  content: string;
  contact: string;
  appVersion: string;
  platform: string;
  deviceModel: string;
  status: FeedbackStatus;
  createdAt: number;
}

export type FeedbackSummary = Record<FeedbackStatus | 'total', number>;

export interface FeedbackList {
  success: true;
  feedback: FeedbackItem[];
  summary: FeedbackSummary;
  categories: string[];
}
