import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AssistantAction, AssistantConversation, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { AuthService } from '@yoga/platform/auth';
import { ZEN_UI, ZenConfirmService } from '@yoga/platform/ui';
import { toolLabel } from './assistant-format';
import { errorMessage, streamAnswer, streamingView, toView, ViewMessage } from './assistant-chat';

export const STUDENT_SAMPLE_QUESTIONS = [
  'Tối nay có lớp nào ở chi nhánh của tôi?',
  'Thẻ của tôi còn mấy buổi, hết hạn khi nào?',
  'Cuối tuần này có lớp Yin không?',
  'Có video giãn cơ nào dưới 20 phút?'
];

export const SAMPLE_QUESTIONS = [
  'Doanh thu tháng này so với tháng trước thế nào?',
  'Tuần trước lớp nào có sĩ số thấp nhất?',
  'Tỷ lệ vào lớp online tháng trước là bao nhiêu?',
  'Gói thẻ nào bán chạy nhất 30 ngày qua?'
];

export const RECEPTIONIST_SAMPLE_QUESTIONS = [
  'Hôm nay chi nhánh có những lớp nào, lớp nào còn chỗ?',
  'Lớp 18:00 hôm nay có những ai đã đặt?',
  'Học viên Hoa còn mấy buổi, thẻ hết hạn khi nào?',
  'Ngày mai lớp nào đã kín chỗ?'
];

export const INSTRUCTOR_SAMPLE_QUESTIONS = [
  'Tuần này tôi dạy những lớp nào?',
  'Lớp tối nay của tôi có bao nhiêu học viên?',
  'Ai đã điểm danh lớp sáng nay của tôi?',
  'Ngày mai tôi có lớp nào gần kín chỗ?'
];

export const HEALTH_CONSENT_TEXT =
  'Trợ lý sẽ đọc 3 mục có/không trong hồ sơ sức khỏe của bạn (đang chấn thương, bệnh tim/huyết áp, đang mang thai) ' +
  'để loại các video không phù hợp khi gợi ý bài tập. Ghi chú chi tiết và liên hệ khẩn cấp không được dùng. ' +
  'Gợi ý không thay cho tư vấn của huấn luyện viên hoặc bác sĩ. Bạn có thể tắt bất cứ lúc nào.';

export type AssistantMode = 'manager' | 'student' | 'receptionist' | 'instructor';
type Mode = AssistantMode;

/** Which assistant the signed-in user gets; the backend picks the same one from the role. */
export function assistantModeOf(auth: Pick<AuthService, 'isStudent'> & Partial<Pick<AuthService, 'isReceptionist' | 'isInstructor'>>): AssistantMode {
  if (auth.isStudent()) return 'student';
  if (auth.isReceptionist?.()) return 'receptionist';
  if (auth.isInstructor?.()) return 'instructor';
  return 'manager';
}

/** Whether the backend has the assistant for this mode switched on. */
export function assistantEnabledFor(mode: AssistantMode, s: { studentChat?: boolean; staffChat?: boolean; managerChat?: boolean } | null | undefined): boolean {
  if (mode === 'student') return !!s?.studentChat;
  if (mode === 'receptionist' || mode === 'instructor') return !!s?.staffChat;
  return !!s?.managerChat;
}

export const ASSISTANT_SAMPLES: Record<AssistantMode, string[]> = {
  manager: SAMPLE_QUESTIONS,
  student: STUDENT_SAMPLE_QUESTIONS,
  receptionist: RECEPTIONIST_SAMPLE_QUESTIONS,
  instructor: INSTRUCTOR_SAMPLE_QUESTIONS
};

export const ASSISTANT_HEADINGS: Record<AssistantMode, string> = {
  manager: 'Trợ lý số liệu', student: 'Trợ lý An Yên', receptionist: 'Trợ lý lễ tân', instructor: 'Trợ lý huấn luyện viên'
};

/**
 * Trợ lý AI toàn trang. Backend chọn trợ lý theo vai trò: chủ chuỗi/quản lý (số liệu), học viên (lớp, thẻ, video, đề
 * xuất đặt chỗ, gợi ý theo sức khỏe khi đồng ý), lễ tân và HLV (lịch lớp, danh sách học viên). Câu trả lời hiện dần.
 */
@Component({
  selector: 'yoga-report-assistant',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ...ZEN_UI],
  templateUrl: './report-assistant.component.html',
  styleUrl: './report-assistant.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReportAssistantComponent implements OnInit {
  private readonly api = inject(ReportAssistantApi);
  private readonly confirm = inject(ZenConfirmService);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly thread = viewChild<ElementRef<HTMLElement>>('thread');

  readonly enabled = signal<boolean | null>(null);
  readonly conversations = signal<AssistantConversation[]>([]);
  readonly activeId = signal<string | null>(null);
  readonly messages = signal<ViewMessage[]>([]);
  readonly draft = signal('');
  readonly asking = signal(false);
  readonly loadingMessages = signal(false);
  readonly error = signal<string | null>(null);
  readonly healthConsent = signal(false);
  readonly savingConsent = signal(false);

  readonly mode = computed<Mode>(() => assistantModeOf(this.auth));
  readonly student = computed(() => this.mode() === 'student');
  readonly staff = computed(() => this.mode() === 'receptionist' || this.mode() === 'instructor');
  readonly samples = computed(() => ASSISTANT_SAMPLES[this.mode()]);
  readonly heading = computed(() => ASSISTANT_HEADINGS[this.mode()]);
  readonly subtitle = computed(() => ({
    manager: 'Hỏi về doanh thu, lớp online và sĩ số bằng câu thường. Trợ lý tra các báo cáo hiện có, chỉ đọc số liệu.',
    student: 'Hỏi lịch lớp, thẻ tập, khóa học và video bằng câu thường. Trợ lý chỉ tra cứu; bạn tự bấm đặt chỗ.',
    receptionist: 'Tra lịch lớp của chi nhánh, danh sách học viên từng buổi, thẻ và lịch đặt của học viên. Chỉ tra cứu.',
    instructor: 'Xem lịch dạy và danh sách học viên các lớp của bạn bằng câu thường. Chỉ tra cứu.'
  })[this.mode()]);
  readonly placeholder = computed(() => ({
    manager: 'Ví dụ: Doanh thu chi nhánh Cầu Giấy tháng 10 so với tháng 9?',
    student: 'Ví dụ: Tối mai có lớp Hatha nào ở Cầu Giấy?',
    receptionist: 'Ví dụ: Lớp 18:00 hôm nay còn mấy chỗ, ai đã đặt?',
    instructor: 'Ví dụ: Tuần này tôi dạy những lớp nào?'
  })[this.mode()]);
  readonly toolLabel = toolLabel;
  readonly offText = 'Tính năng đang được chuẩn bị hoặc chưa được quản trị hệ thống bật.';
  readonly consentText = HEALTH_CONSENT_TEXT;

  ngOnInit(): void {
    this.api.status().subscribe({
      next: s => {
        const on = assistantEnabledFor(this.mode(), s);
        this.enabled.set(on);
        if (!on) return;
        this.loadConversations(true);
        if (this.student()) {
          this.api.healthConsent().subscribe({ next: c => this.healthConsent.set(!!c?.consented), error: () => undefined });
        }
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
        this.messages.set((list ?? []).map(toView));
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

  /** Creates the conversation on the first question, then streams the answer as the assistant writes it. */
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
      let id = this.activeId();
      if (!id) {
        const created = await firstValueFrom(this.api.create());
        id = created.id;
        this.activeId.set(id);
        this.conversations.update(list => [created, ...list]);
      }
      const answer = await streamAnswer(this.api, id, text, (shown, tool) => {
        this.messages.update(list => [...list.slice(0, -1), streamingView(shown, tool)]);
        this.scrollToEnd();
      });
      this.messages.update(list => [...list.slice(0, -1), toView(answer.message)]);
      this.conversations.update(list => {
        const current = list.find(c => c.id === id);
        const updated = { ...(current ?? { id: id!, createdAt: new Date().toISOString() }), title: answer.title, lastMessageAt: new Date().toISOString() };
        return [updated as AssistantConversation, ...list.filter(c => c.id !== id)];
      });
    } catch (err) {
      // The question was not stored: take it (and the half-written answer) back out and keep it in the box to retry.
      this.messages.update(list => list.slice(0, -2));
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

  /** Turning on asks for confirmation with what is read; turning off is immediate. */
  async toggleHealthConsent(): Promise<void> {
    if (this.savingConsent()) return;
    const next = !this.healthConsent();
    if (next) {
      const ok = await this.confirm.confirm({
        title: 'Gợi ý theo sức khỏe',
        message: this.consentText,
        confirmText: 'Đồng ý và bật',
        type: 'info'
      });
      if (!ok) return;
    }
    this.savingConsent.set(true);
    this.api.setHealthConsent(next).subscribe({
      next: c => { this.savingConsent.set(false); this.healthConsent.set(!!c?.consented); },
      error: err => { this.savingConsent.set(false); this.error.set(errorMessage(err, 'Không lưu được lựa chọn.')); }
    });
  }

  /** Opens the normal booking dialog on the calendar; the student picks the pass and confirms there. */
  book(action: AssistantAction): void {
    if (action.type === 'BOOK_CLASS' && action.scheduleId) {
      void this.router.navigate(['/schedule/calendar'], { queryParams: { book: action.scheduleId } });
    }
  }

  private scrollToEnd(): void {
    setTimeout(() => {
      const el = this.thread()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }
}
