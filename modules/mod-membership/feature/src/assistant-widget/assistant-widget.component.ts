import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AssistantAction, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { AuthService } from '@yoga/platform/auth';
import { ZEN_UI, ZenConfirmService } from '@yoga/platform/ui';
import { toolLabel } from '../report-assistant/assistant-format';
import { errorMessage, streamAnswer, streamingView, toView, ViewMessage } from '../report-assistant/assistant-chat';
import {
  ASSISTANT_HEADINGS, ASSISTANT_SAMPLES, AssistantMode, assistantEnabledFor, assistantModeOf, HEALTH_CONSENT_TEXT
} from '../report-assistant/report-assistant.component';

const SUBTITLES: Record<AssistantMode, string> = {
  manager: 'Hỏi doanh thu, sĩ số, lớp online',
  student: 'Tìm lớp, xem thẻ, khóa học, video',
  receptionist: 'Tra lịch lớp, học viên, thẻ tập',
  instructor: 'Lịch dạy, danh sách học viên'
};

/**
 * Nút chat AI nổi ở góc phải dưới cho mọi vai trò có trợ lý (học viên, lễ tân, HLV, quản lý). Bấm vào mở khung chat
 * nhỏ ngay tại chỗ; hội thoại dùng chung với trang Trợ Lý AI (mở lại hội thoại gần nhất); câu trả lời hiện dần.
 * Ẩn hẳn khi backend chưa bật trợ lý của vai trò đó.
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
  private readonly confirm = inject(ZenConfirmService);
  private readonly auth = inject(AuthService);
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
  readonly healthConsent = signal(false);
  readonly savingConsent = signal(false);

  readonly mode = computed<AssistantMode>(() => assistantModeOf(this.auth));
  readonly student = computed(() => this.mode() === 'student');
  readonly samples = computed(() => ASSISTANT_SAMPLES[this.mode()]);
  readonly heading = computed(() => ASSISTANT_HEADINGS[this.mode()]);
  readonly subtitle = computed(() => SUBTITLES[this.mode()]);
  readonly toolLabel = toolLabel;
  readonly consentText = HEALTH_CONSENT_TEXT;
  private loaded = false;

  ngOnInit(): void {
    this.api.status().subscribe({ next: s => this.enabled.set(assistantEnabledFor(this.mode(), s)), error: () => this.enabled.set(false) });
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

  /** Reopens the user's latest conversation so the floating chat and the full page stay in step. */
  private loadLatest(): void {
    this.loaded = true;
    this.loading.set(true);
    if (this.student()) this.api.healthConsent().subscribe({ next: c => this.healthConsent.set(!!c?.consented), error: () => undefined });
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
            this.messages.set((msgs ?? []).map(toView));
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
    this.messages.update(list => [...list, toView({ role: 'USER', text, toolsUsed: [], actions: [], createdAt: new Date().toISOString() }),
      streamingView('', null)]);
    this.scrollToEnd();
    try {
      let id = this.conversationId();
      if (!id) {
        id = (await firstValueFrom(this.api.create())).id;
        this.conversationId.set(id);
      }
      const answer = await streamAnswer(this.api, id, text, (shown, tool) => {
        this.messages.update(list => [...list.slice(0, -1), streamingView(shown, tool)]);
        this.scrollToEnd();
      });
      this.messages.update(list => [...list.slice(0, -1), toView(answer.message)]);
    } catch (err) {
      this.messages.update(list => list.slice(0, -2));
      this.draft.set(text);
      this.error.set(errorMessage(err, 'Trợ lý chưa trả lời được. Vui lòng thử lại.'));
    } finally {
      this.asking.set(false);
      this.scrollToEnd();
      this.focusInput();
    }
  }

  /** Turning on asks for confirmation with exactly what is read; turning off is immediate. */
  async toggleHealthConsent(): Promise<void> {
    if (this.savingConsent()) return;
    const next = !this.healthConsent();
    if (next) {
      const ok = await this.confirm.confirm({ title: 'Gợi ý theo sức khỏe', message: this.consentText, confirmText: 'Đồng ý và bật', type: 'info' });
      if (!ok) return;
    }
    this.savingConsent.set(true);
    this.api.setHealthConsent(next).subscribe({
      next: c => { this.savingConsent.set(false); this.healthConsent.set(!!c?.consented); },
      error: err => { this.savingConsent.set(false); this.error.set(errorMessage(err, 'Không lưu được lựa chọn.')); }
    });
  }

  /** Opens the usual booking dialog on the calendar; the student picks the pass and confirms there. */
  book(action: AssistantAction): void {
    if (action.type !== 'BOOK_CLASS' || !action.scheduleId) return;
    this.open.set(false);
    void this.router.navigate(['/schedule/calendar'], { queryParams: { book: action.scheduleId } });
  }

  openHealthProfile(): void {
    this.open.set(false);
    void this.router.navigate(['/membership/health-profile']);
  }

  openFullPage(): void {
    this.open.set(false);
    void this.router.navigate(['/membership/assistant']);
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
