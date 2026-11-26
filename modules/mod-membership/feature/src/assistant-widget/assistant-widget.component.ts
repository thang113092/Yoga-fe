import { ChangeDetectionStrategy, Component, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AssistantAction, AssistantMessage, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { ZEN_UI } from '@yoga/platform/ui';
import { AnswerBlock, formatAnswer, toolLabel } from '../report-assistant/assistant-format';
import { STUDENT_SAMPLE_QUESTIONS } from '../report-assistant/report-assistant.component';

interface ViewMessage extends AssistantMessage {
  blocks: AnswerBlock[];
  actions: AssistantAction[];
}

function errorMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { message?: unknown } } | null)?.error;
  return body && typeof body.message === 'string' && body.message ? body.message : fallback;
}

/**
 * Nút chat AI nổi ở góc phải dưới cho học viên. Bấm vào mở khung chat nhỏ ngay tại chỗ; hội thoại dùng chung với
 * trang Trợ Lý AI (mở lại hội thoại gần nhất). Ẩn hẳn khi backend chưa bật trợ lý học viên.
 */
@Component({
  selector: 'yoga-assistant-widget',
  standalone: true,
  imports: [CommonModule, FormsModule, ...ZEN_UI],
  templateUrl: './assistant-widget.component.html',
  styleUrl: './assistant-widget.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onDocumentKeydown($event)' }
})
export class AssistantWidgetComponent implements OnInit {
  private readonly api = inject(ReportAssistantApi);
  private readonly router = inject(Router);
  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');
  private readonly input = viewChild<ElementRef<HTMLTextAreaElement>>('input');

  readonly enabled = signal(false);
  readonly open = signal(false);
  readonly conversationId = signal<string | null>(null);
  readonly messages = signal<ViewMessage[]>([]);
  readonly draft = signal('');
  readonly asking = signal(false);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  readonly samples = STUDENT_SAMPLE_QUESTIONS;
  readonly toolLabel = toolLabel;
  private loaded = false;

  ngOnInit(): void {
    this.api.status().subscribe({ next: s => this.enabled.set(!!s?.studentChat), error: () => this.enabled.set(false) });
  }

  toggle(): void {
    if (this.open()) {
      this.open.set(false);
      return;
    }
    this.open.set(true);
    if (!this.loaded) this.loadLatest();
    this.focusInput();
    this.scrollToEnd();
  }

  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.open()) this.close();
  }

  close(): void {
    this.open.set(false);
  }

  /** Reopens the student's latest conversation so the floating chat and the full page stay in step. */
  private loadLatest(): void {
    this.loaded = true;
    this.loading.set(true);
    this.api.conversations().subscribe({
      next: list => {
        const latest = list?.[0];
        if (!latest) {
          this.loading.set(false);
          return;
        }
        this.conversationId.set(latest.id);
        this.api.messages(latest.id).subscribe({
          next: msgs => {
            this.loading.set(false);
            this.messages.set((msgs ?? []).map(m => this.view(m)));
            this.scrollToEnd();
          },
          error: err => {
            this.loading.set(false);
            this.error.set(errorMessage(err, 'Không tải được hội thoại.'));
          }
        });
      },
      error: err => {
        this.loading.set(false);
        this.error.set(errorMessage(err, 'Không tải được hội thoại.'));
      }
    });
  }

  startNew(): void {
    if (this.asking()) return;
    this.conversationId.set(null);
    this.messages.set([]);
    this.error.set(null);
    this.draft.set('');
    this.focusInput();
  }

  useSample(q: string): void {
    this.draft.set(q);
    void this.send();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.send();
    }
  }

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
    this.messages.update(list => [...list, this.view({ role: 'USER', text, toolsUsed: [], actions: [], createdAt: new Date().toISOString() })]);
    this.scrollToEnd();
    try {
      let id = this.conversationId();
      if (!id) {
        id = (await firstValueFrom(this.api.create())).id;
        this.conversationId.set(id);
      }
      const answer = await firstValueFrom(this.api.ask(id, text));
      this.messages.update(list => [...list, this.view(answer.message)]);
    } catch (err) {
      this.messages.update(list => list.slice(0, -1));
      this.draft.set(text);
      this.error.set(errorMessage(err, 'Trợ lý chưa trả lời được. Vui lòng thử lại.'));
    } finally {
      this.asking.set(false);
      this.scrollToEnd();
      this.focusInput();
    }
  }

  /** Opens the usual booking dialog on the calendar; the student picks the pass and confirms there. */
  book(action: AssistantAction): void {
    if (action.type !== 'BOOK_CLASS' || !action.scheduleId) return;
    this.open.set(false);
    void this.router.navigate(['/schedule/calendar'], { queryParams: { book: action.scheduleId } });
  }

  openFullPage(): void {
    this.open.set(false);
    void this.router.navigate(['/membership/assistant']);
  }

  private view(m: AssistantMessage): ViewMessage {
    return {
      ...m,
      toolsUsed: m.toolsUsed ?? [],
      actions: (m.actions ?? []).filter(a => a?.type === 'BOOK_CLASS' && !!a.scheduleId),
      blocks: m.role === 'MODEL' ? formatAnswer(m.text) : []
    };
  }

  private scrollToEnd(): void {
    setTimeout(() => {
      const el = this.thread()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private focusInput(): void {
    setTimeout(() => this.input()?.nativeElement.focus());
  }
}
