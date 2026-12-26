export type Lang = 'ar' | 'en';

export type StudioTab =
  | 'search'
  | 'voice'
  | 'tts'
  | 'music'
  | 'media'
  | 'chat';

export interface KnowledgeNote {
  id: number;
  title: string;
  content: string;
  category: string;
  embeddingJson?: string | null;
  createdAt: string;
  score?: number;
}

export interface SearchMatchItem {
  id: string;
  title: string;
  content: string;
  category: string;
  score: number;
  source: 'cloudsql' | 'input';
}

export interface MediaHistoryItem {
  id: number;
  kind: 'image' | 'video' | 'audio' | 'research';
  prompt: string;
  metaJson: string;
  resultText?: string | null;
  createdAt: string;
}

export interface ChatSpace {
  name: string;
  displayName?: string;
  type?: string;
}

export interface ChatMessageItem {
  name: string;
  text?: string;
  createTime?: string;
  sender?: {
    displayName?: string;
    type?: string;
  };
}

export interface ResearchStatusResponse {
  id: string;
  status: string;
  fullText: string;
  thoughts: string[];
  citations: Array<{ title?: string; url: string }>;
  error?: string;
}
