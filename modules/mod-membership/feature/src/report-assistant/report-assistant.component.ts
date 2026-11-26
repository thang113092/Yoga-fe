import { ChangeDetectionStrategy, Component, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { AssistantConversation, AssistantMessage, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { ZEN_UI, ZenConfirmService } from '@yoga/platform/ui';
import { AnswerBlock, formatAnswer, toolLabel } from './assistant-format';

export const SAMPLE_QUESTIONS = [
  'Doanh thu tháng này so với tháng trước thế nào?',
  'Tuần trước lớp nào có sĩ số thấp nhất?',
  'Tỷ lệ vào lớp online tháng trước là bao nhiêu?',
  'Gói thẻ nào bán chạy nhất 30 ngày qua?'
];

interface ViewMessage extends AssistantMessage {
  blocks: AnswerBlock[];
}

function errorMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { message?: unknown } } | null)?.error;
  return body && typeof body.message === 'string' && body.message ? body.message : fallback;
}

/** Trợ lý số liệu: chủ chuỗi và quản lý chi nhánh hỏi báo cáo bằng câu thường; AI tra các báo cáo hiện có. */
@Component({
  selector: 'yoga-report-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule, ...ZEN_UI],
  templateUrl: './report-assistant.component.html',
  styleUrl: './report-assistant.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReportAssistantComponent implements OnInit {
  private readonly api = inject(ReportAssistantApi);
  private readonly confirm = inject(ZenConfirmService);
  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');

  readonly enabled = signal<boolean | null>(null);
  readonly conversations = signal<AssistantConversation[]>([]);
  readonly activeId = signal<string | null>(null);
  readonly messages = signal<ViewMessage[]>([]);
  readonly draft = signal('');
  readonly asking = signal(false);
  readonly loadingMessages = signal(false);
  readonly error = signal<string | null>(null);

  readonly samples = SAMPLE_QUESTIONS;
  readonly toolLabel = toolLabel;

  ngOnInit(): void {
    this.api.status().subscribe({
      next: s => {
        this.enabled.set(!!s?.managerChat);
        if (s?.managerChat) this.loadConversations(true);
      },
      error: () => this.enabled.set(false)
    });
  }

  loadConversations(openFirst = false): void {
    this.api.conversations().subscribe({
      next: list => {
        this.conversations.set(list ?? []);
        if (openFirst && list?.length) this.open(list[0].id);
      },
      error: err => this.error.set(errorMessage(err, 'Không tải được danh sách hội thoại.'))
    });
  }

  open(id: string): void {
    if (this.asking() || id === this.activeId()) return;
    this.activeId.set(id);
    this.messages.set([]);
    this.error.set(null);
    this.loadingMessages.set(true);
    this.api.messages(id).subscribe({
      next: list => {
        this.loadingMessages.set(false);
        this.messages.set((list ?? []).map(m => this.view(m)));
        this.scrollToEnd();
      },
      error: err => {
        this.loadingMessages.set(false);
        this.error.set(errorMessage(err, 'Không tải được hội thoại.'));
      }
    });
  }

  startNew(): void {
    if (this.asking()) return;
    this.activeId.set(null);
    this.messages.set([]);
    this.error.set(null);
    this.draft.set('');
  }

  useSample(question: string): void {
    this.draft.set(question);
    void this.send();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.send();
    }
  }

  /** Creates the conversation on the first question, then waits for the answer (the assistant may query several reports). */
  async send(): Promise<void> {
    const text = this.draft().trim();
    if (!text || this.asking()) return;
    if (text.length > 2000) {
      this.error.set('Câu hỏi tối đa 2000 ký tự.');
      return;
    }
    this.asking.set(true);
    this.error.set(null);
    this.draft.set('');
    this.messages.update(list => [...list, this.view({ role: 'USER', text, toolsUsed: [], createdAt: new Date().toISOString() })]);
    this.scrollToEnd();
    try {
      let id = this.activeId();
      if (!id) {
        const created = await firstValueFrom(this.api.create());
        id = created.id;
        this.activeId.set(id);
        this.conversations.update(list => [created, ...list]);
      }
      const answer = await firstValueFrom(this.api.ask(id, text));
      this.messages.update(list => [...list, this.view(answer.message)]);
      this.conversations.update(list => {
        const current = list.find(c => c.id === id);
        const updated = { ...(current ?? { id: id!, createdAt: new Date().toISOString() }), title: answer.title, lastMessageAt: new Date().toISOString() };
        return [updated as AssistantConversation, ...list.filter(c => c.id !== id)];
      });
    } catch (err) {
      // The question was not stored: take it back out and keep it in the box to retry.
      this.messages.update(list => list.slice(0, -1));
      this.draft.set(text);
      this.error.set(errorMessage(err, 'Trợ lý chưa trả lời được. Vui lòng thử lại.'));
    } finally {
      this.asking.set(false);
      this.scrollToEnd();
    }
  }

  async remove(c: AssistantConversation): Promise<void> {
    const ok = await this.confirm.confirmDelete({ title: 'Xóa hội thoại', itemName: c.title, details: 'Không thể hoàn tác.' });
    if (!ok) return;
    this.api.delete(c.id).subscribe({
      next: () => {
        this.conversations.update(list => list.filter(x => x.id !== c.id));
        if (this.activeId() === c.id) this.startNew();
      },
      error: err => this.error.set(errorMessage(err, 'Không xóa được hội thoại.'))
    });
  }

  private view(m: AssistantMessage): ViewMessage {
    return { ...m, toolsUsed: m.toolsUsed ?? [], blocks: m.role === 'MODEL' ? formatAnswer(m.text) : [] };
  }

  private scrollToEnd(): void {
    setTimeout(() => {
      const el = this.thread()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
}
