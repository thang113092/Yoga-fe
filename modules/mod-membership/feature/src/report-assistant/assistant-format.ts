/**
 * Renders the assistant's answer without innerHTML: the model may write "- " bullets and **bold**, nothing else is
 * interpreted. Everything stays text, so a model or data mistake cannot inject markup.
 */
export interface TextRun {
  text: string;
  bold: boolean;
}

export interface AnswerBlock {
  kind: 'p' | 'li';
  runs: TextRun[];
}

export function splitBold(line: string): TextRun[] {
  const runs: TextRun[] = [];
  const parts = line.split('**');
  // An odd number of parts means every ** has a partner; otherwise keep the stars as text.
  if (parts.length % 2 === 0) return [{ text: line, bold: false }];
  parts.forEach((text, i) => {
    if (text) runs.push({ text, bold: i % 2 === 1 });
  });
  return runs;
}

export function formatAnswer(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  for (const raw of (text ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (bullet) blocks.push({ kind: 'li', runs: splitBold(bullet[1]) });
    else blocks.push({ kind: 'p', runs: splitBold(line.replace(/^#+\s*/, '')) });
  }
  return blocks;
}

const TOOL_LABELS: Record<string, string> = {
  list_branches: 'Chi nhánh',
  get_revenue_report: 'Doanh thu',
  get_online_report: 'Báo cáo online',
  get_class_occupancy: 'Sĩ số lớp',
  search_classes: 'Lịch lớp',
  get_my_passes: 'Thẻ của bạn',
  get_my_bookings: 'Lịch đã đặt',
  search_courses: 'Khóa học',
  search_videos: 'Thư viện video',
  propose_booking: 'Kiểm tra chỗ trống'
};

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}
