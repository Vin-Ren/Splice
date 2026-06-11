// Published /v1 contract types — standalone (no imports) so it copies as one
// file into each consumer app.
export type FeedbackType = 'bug' | 'feature';
export type FeedbackStatus = 'open' | 'planned' | 'progress' | 'shipped';
export type ListFilter = 'all' | 'bug' | 'feature' | 'open' | 'shipped';

export interface FeedbackItem {
  id: number;
  app: string;
  type: FeedbackType;
  target: string;
  title: string;
  description: string;
  status: FeedbackStatus;
  author: string;
  score: number;
  createdAt: number;
}

export interface ListResponse {
  items: FeedbackItem[];
  count: number;
}

export interface VoteResponse {
  id: number;
  score: number;
}

export interface SubmitInput {
  type: FeedbackType;
  target: string;
  title: string;
  description?: string;
  name?: string;
  contact?: string;
}
