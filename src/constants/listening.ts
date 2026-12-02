/** 听力精听分类常量（独立文件，避免 ListeningPage 被同步引用进首屏 index chunk） */
import type { ListeningCategory } from '@/types';

export const LISTENING_CATEGORIES: { id: ListeningCategory; label: string }[] = [
  { id: 'toefl-new', label: 'TOEFL（新版）' },
  { id: 'toefl-old', label: 'TOEFL（旧版）' },
  { id: 'toefl-junior', label: 'TOEFL Junior' },
  { id: 'ielts', label: '雅思（IELTS）' },
];

export function categoryLabel(id: ListeningCategory): string {
  return LISTENING_CATEGORIES.find((c) => c.id === id)?.label || 'TOEFL（新版）';
}
