import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '@yoga/platform/auth';
import { ZEN_UI, ZenConfirmService, ZenSelectOption, ZenTabItem, ZenToastService } from '@yoga/platform/ui';
import {
  BranchItem,
  InstructorItem,
  InstructorPay,
  PayRatePolicy,
  PayrollAction,
  PayrollApi,
  PayrollRun,
  PayrollRunSession,
  PayrollPreview,
  SavePayRatePolicyReq,
  ScheduleApi
} from '@yoga/mod-schedule/data-access';

type PayrollTab = 'preview' | 'policies';

interface PolicyForm {
  instructorId: string;
  basePayPerClass: number | null;
  effectiveFrom: string;
}

const MODE_LABELS: Record<string, string> = { IN_PERSON: 'Tại phòng', ONLINE: 'Online', HYBRID: 'Hybrid' };

function vnToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Lương huấn luyện viên theo tháng (CSV cho Excel) và đơn giá theo buổi. */
export function buildPayrollCsv(preview: PayrollPreview, branchName = ''): string {
  const fmtTime = (iso: string) => new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  }).format(new Date(iso));
  const rows: unknown[][] = [
    ['Lương huấn luyện viên', `Tháng ${String(preview.month).padStart(2, '0')}/${preview.year}`, branchName || 'Tất cả cơ sở'],
    [],
    ['Huấn luyện viên', 'Buổi tại phòng', 'Buổi online', 'Buổi hybrid', 'Học viên', 'Học viên online', 'Buổi chưa có đơn giá', 'Tổng lương (VND)']
  ];
  for (const p of preview.instructors) {
    rows.push([p.instructorName, p.studioSessions, p.onlineSessions, p.hybridSessions, p.attended, p.onlineAttended, p.unpricedSessions, Number(p.total ?? 0)]);
  }
  rows.push(['Tổng cộng', '', '', '', '', '', preview.unpricedSessions, Number(preview.total ?? 0)]);
  rows.push([]);
  rows.push(['Chi tiết buổi dạy']);
  rows.push(['Huấn luyện viên', 'Thời gian', 'Lớp', 'Hình thức', 'Học viên', 'Học viên online', 'Đơn giá buổi', 'Thành tiền']);
  for (const p of preview.instructors) {
    for (const l of p.lines) {
      rows.push([
        p.instructorName, fmtTime(l.startTime), l.className, MODE_LABELS[l.deliveryMode] ?? l.deliveryMode,
        l.attended, l.onlineAttended,
        l.sessionRate ?? 'Chưa có đơn giá', l.lineTotal ?? ''
      ]);
    }
  }
  return '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}

@Component({
  selector: 'yoga-payroll',
  standalone: true,
  imports: [CommonModule, FormsModule, ...ZEN_UI],
  templateUrl: './payroll.component.html',
  styleUrls: ['./payroll.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PayrollComponent implements OnInit {
  private readonly payrollApi = inject(PayrollApi);
  private readonly scheduleApi = inject(ScheduleApi);
  private readonly toast = inject(ZenToastService);
  private readonly confirm = inject(ZenConfirmService);
  protected readonly auth = inject(AuthService);

  readonly tabs: ZenTabItem<PayrollTab>[] = [
    { key: 'preview', label: 'Bảng lương tháng', icon: 'banknote' },
    { key: 'policies', label: 'Đơn giá', icon: 'tag' }
  ];
  readonly activeTab = signal<PayrollTab>('preview');

  readonly canAdmin = computed(() => this.auth.isSuperAdmin());
  readonly isInstructorOnly = computed(() => this.auth.isInstructor() && !this.auth.isSuperAdmin() && !this.auth.isBranchManager());
  readonly showBranchFilter = computed(() => this.auth.isSuperAdmin() || this.auth.isBranchManager());

  readonly branches = signal<BranchItem[]>([]);
  readonly instructors = signal<InstructorItem[]>([]);

  // ---- Bảng lương tháng
  readonly year = signal(new Date().getFullYear());
  readonly month = signal(new Date().getMonth() + 1);
  readonly branchId = signal('');
  readonly preview = signal<PayrollPreview | null>(null);
  readonly loadingPreview = signal(false);
  readonly previewError = signal<string | null>(null);
  readonly runs = signal<PayrollRun[]>([]);
  readonly runsError = signal<string | null>(null);
  readonly runsLoading = signal(false);
  readonly busy = signal(false);
  readonly openRunId = signal<string | null>(null);
  readonly runSessions = signal<PayrollRunSession[]>([]);
  readonly runSessionsLoading = signal(false);
  readonly runSessionsError = signal<string | null>(null);
  readonly showRuns = computed(() => this.isInstructorOnly() || (this.canAdmin() && !this.branchId()));
  private previewRequest = 0;
  private runsRequest = 0;
  private detailsRequest = 0;
  readonly expanded = signal<ReadonlySet<string>>(new Set());

  // ---- Đơn giá
  readonly policies = signal<PayRatePolicy[]>([]);
  readonly loadingPolicies = signal(false);
  readonly policiesLoaded = signal(false);
  readonly policiesError = signal<string | null>(null);
  readonly showInactive = signal(false);
  readonly formOpen = signal(false);
  readonly form = signal<PolicyForm | null>(null);
  readonly formError = signal<string | null>(null);
  readonly saving = signal(false);

  readonly monthOptions: ZenSelectOption[] = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: `Tháng ${i + 1}` }));
  readonly yearOptions = computed<ZenSelectOption[]>(() => {
    const now = new Date().getFullYear();
    return [now + 1, now, now - 1, now - 2].map(y => ({ value: String(y), label: String(y) }));
  });

  readonly branchOptions = computed<ZenSelectOption[]>(() => {
    const opts: ZenSelectOption[] = this.auth.isSuperAdmin() ? [{ value: 'ALL', label: 'Tất cả cơ sở' }] : [];
    return [...opts, ...this.branches().map(b => ({ value: b.id, label: b.name, sublabel: b.code }))];
  });
  readonly instructorOptions = computed<ZenSelectOption[]>(() =>
    this.instructors().map(i => ({ value: i.id, label: i.fullName, sublabel: i.phone || i.email || undefined })));

  readonly visiblePolicies = computed(() => this.policies().filter(p => p.branchId === null && (this.showInactive() || p.active)));

  readonly summary = computed(() => {
    const p = this.preview();
    const list = p?.instructors ?? [];
    return {
      instructors: list.length,
      sessions: list.reduce((s, i) => s + i.studioSessions + i.onlineSessions + i.hybridSessions, 0),
      attended: list.reduce((s, i) => s + i.attended, 0),
      total: Number(p?.total ?? 0),
      unpriced: p?.unpricedSessions ?? 0
    };
  });

  ngOnInit(): void {
    if (this.showBranchFilter()) {
      this.scheduleApi.getBranches().subscribe({
        next: list => {
          const mine = new Set(this.auth.branchIds());
          const home = this.auth.userHomeBranchId();
          const active = (list ?? []).filter(b => !b.isVirtual && b.isActive !== false);
          this.branches.set(this.auth.isSuperAdmin() ? active : active.filter(b => b.id === home || mine.has(b.id)));
          if (!this.auth.isSuperAdmin() && !this.branchId()) this.branchId.set(home && this.branches().some(b => b.id === home) ? home : (this.branches()[0]?.id ?? ''));
          this.loadPreview();
        },
        error: () => this.loadPreview()
      });
    } else {
      this.loadPreview();
    }
  }

  setTab(tab: PayrollTab): void {
    this.activeTab.set(tab);
    if (tab === 'policies' && !this.policiesLoaded()) this.loadPolicies();
  }

  // ------------------------------------------------------------ preview

  loadPreview(): void {
    const request = ++this.previewRequest;
    this.preview.set(null);
    this.loadRuns();
    this.loadingPreview.set(true);
    this.previewError.set(null);
    this.payrollApi.getPreview({
      year: this.year(),
      month: this.month(),
      branchId: this.showBranchFilter() ? (this.branchId() || undefined) : undefined
    }).subscribe({
      next: p => {
        if (request !== this.previewRequest) return;
        this.preview.set(p);
        this.expanded.set(new Set());
        this.loadingPreview.set(false);
      },
      error: err => {
        if (request !== this.previewRequest) return;
        this.previewError.set(err?.error?.message || err?.message || 'Không tải được bảng lương.');
        this.loadingPreview.set(false);
      }
    });
  }


  loadRuns(year = this.year(), month = this.month()): void {
    const request = ++this.runsRequest;
    this.runs.set([]);
    this.runsError.set(null);
    this.openRunId.set(null);
    this.runSessions.set([]);
    this.runsLoading.set(this.showRuns());
    if (!this.showRuns()) return;
    this.payrollApi.getRuns(year, month).subscribe({
      next: runs => {
        if (request !== this.runsRequest) return;
        this.runs.set(runs ?? []);
        this.runsLoading.set(false);
      },
      error: err => {
        if (request !== this.runsRequest) return;
        this.runsError.set(err?.error?.message || 'Không tải được bảng lương đã lưu.');
        this.runsLoading.set(false);
      }
    });
  }

  runFor(instructorId: string): PayrollRun | undefined {
    return this.runs().find(run => run.instructorId === instructorId);
  }

  canSaveDraft(instructor: InstructorPay): boolean {
    const run = this.runFor(instructor.instructorId);
    return this.canAdmin() && this.showRuns() && !this.runsLoading() && !this.runsError()
      && !this.loadingPreview() && !this.busy() && instructor.unpricedSessions === 0
      && (!run || run.status === 'DRAFT');
  }

  canApprove(run: PayrollRun): boolean {
    const period = `${run.year}-${String(run.month).padStart(2, '0')}`;
    return period < vnToday().slice(0, 7);
  }

  statusLabel(status: PayrollRun['status']): string {
    return { DRAFT: 'Nháp', APPROVED: 'Đã duyệt', PAID: 'Đã chi', CANCELLED: 'Đã hủy' }[status];
  }

  toggleSavedRun(run: PayrollRun): void {
    const wasOpen = this.openRunId() === run.id;
    this.openRunId.set(wasOpen ? null : run.id);
    this.runSessions.set([]);
    this.runSessionsError.set(null);
    this.runSessionsLoading.set(!wasOpen);
    const request = ++this.detailsRequest;
    if (wasOpen) return;
    this.payrollApi.getRunSessions(run.id).subscribe({
      next: lines => {
        if (this.openRunId() !== run.id || request !== this.detailsRequest) return;
        this.runSessions.set(lines ?? []);
        this.runSessionsLoading.set(false);
      },
      error: err => {
        if (this.openRunId() !== run.id || request !== this.detailsRequest) return;
        this.runSessionsError.set(err?.error?.message || 'Không tải được chi tiết lương đã lưu.');
        this.runSessionsLoading.set(false);
      }
    });
  }

  saveDraft(instructor: InstructorPay): void {
    const p = this.preview();
    if (p && this.canSaveDraft(instructor)) void this.changeRun(instructor.instructorId, instructor.instructorName, p.year, p.month, 'DRAFT');
  }

  async changeRun(instructorId: string, name: string, year: number, month: number, action: PayrollAction): Promise<void> {
    if (!this.canAdmin() || !this.showRuns() || this.busy()) return;
    const labels: Record<PayrollAction, string> = { DRAFT: 'Lưu nháp', APPROVE: 'Duyệt và chốt', PAID: 'Ghi nhận đã chi' };
    const label = labels[action];
    this.busy.set(true);
    try {
      const ok = await this.confirm.confirm({
        type: 'warning',
        title: label,
        itemName: `${name} · ${month}/${year}`,
        message: action === 'PAID' ? 'Chỉ ghi nhận khoản đã chi bên ngoài. Hệ thống không thực hiện chuyển tiền.'
          : action === 'APPROVE' ? 'Sau khi duyệt, số tiền từng buổi của kỳ này sẽ được khóa.'
          : 'Tính và lưu bản nháp cho tất cả cơ sở của huấn luyện viên trong kỳ này.',
        confirmText: label
      });
      if (!ok || this.year() !== year || this.month() !== month || !this.showRuns()) {
        this.busy.set(false);
        return;
      }
      this.payrollApi.changeRun(instructorId, year, month, action).subscribe({
        next: () => {
          this.busy.set(false);
          this.toast.success(`${label} bảng lương thành công.`);
          this.loadRuns();
        },
        error: err => {
          this.busy.set(false);
          this.toast.error(err?.error?.message || 'Không lưu được bảng lương.');
        }
      });
    } catch {
      this.busy.set(false);
    }
  }

  onMonthChange(value: string): void {
    this.month.set(Number(value) || this.month());
    this.loadPreview();
  }

  onYearChange(value: string): void {
    this.year.set(Number(value) || this.year());
    this.loadPreview();
  }

  shiftMonth(delta: number): void {
    const d = new Date(this.year(), this.month() - 1 + delta, 1);
    this.year.set(d.getFullYear());
    this.month.set(d.getMonth() + 1);
    this.loadPreview();
  }

  onBranchChange(value: string): void {
    this.branchId.set(value === 'ALL' ? '' : (value || ''));
    this.loadPreview();
  }

  toggleExpanded(instructorId: string): void {
    this.expanded.update(set => {
      const next = new Set(set);
      if (next.has(instructorId)) next.delete(instructorId); else next.add(instructorId);
      return next;
    });
  }

  isExpanded(instructorId: string): boolean {
    return this.expanded().has(instructorId);
  }

  totalSessions(p: InstructorPay): number {
    return p.studioSessions + p.onlineSessions + p.hybridSessions;
  }

  exportCsv(): void {
    const p = this.preview();
    if (!p) return;
    const branchName = this.branches().find(b => b.id === this.branchId())?.name ?? '';
    const blob = new Blob([buildPayrollCsv(p, branchName)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bang-luong-hlv-${p.year}-${String(p.month).padStart(2, '0')}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  modeLabel(mode: string): string {
    return MODE_LABELS[mode] ?? mode;
  }

  // ------------------------------------------------------------ policies

  loadPolicies(): void {
    this.loadingPolicies.set(true);
    this.policiesError.set(null);
    this.payrollApi.getPolicies().subscribe({
      next: list => {
        this.policies.set(list ?? []);
        this.policiesLoaded.set(true);
        this.loadingPolicies.set(false);
      },
      error: err => {
        this.policiesError.set(err?.error?.message || err?.message || 'Không tải được đơn giá.');
        this.loadingPolicies.set(false);
      }
    });
  }

  openCreate(): void {
    this.form.set({ instructorId: '', basePayPerClass: null, effectiveFrom: vnToday() });
    this.formError.set(null);
    this.formOpen.set(true);
    if (!this.instructors().length) {
      this.scheduleApi.getInstructors().subscribe({
        next: list => this.instructors.set(list ?? []),
        error: () => this.formError.set('Không tải được danh sách huấn luyện viên.')
      });
    }
  }

  closeCreate(): void {
    this.formOpen.set(false);
    this.form.set(null);
  }

  patchForm(patch: Partial<PolicyForm>): void {
    this.form.update(f => f ? { ...f, ...patch } : f);
  }

  private amount(value: number | string | null | undefined): number | null {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }

  submit(): void {
    const f = this.form();
    if (!f || this.saving()) return;
    const base = this.amount(f.basePayPerClass);
    if (!f.instructorId) { this.formError.set('Vui lòng chọn huấn luyện viên.'); return; }
    if (base === null || Number.isNaN(base) || base < 0) { this.formError.set('Đơn giá mỗi buổi phải là số không âm.'); return; }
    const req: SavePayRatePolicyReq = {
      instructorId: f.instructorId,
      basePayPerClass: base,
    };
    if (f.effectiveFrom) req.effectiveFrom = f.effectiveFrom;
    this.saving.set(true);
    this.formError.set(null);
    this.payrollApi.createPolicy(req).subscribe({
      next: () => {
        this.saving.set(false);
        this.closeCreate();
        this.toast.success('Đã lưu đơn giá mới. Đơn giá cũ đã được đóng từ ngày hiệu lực.');
        this.loadPolicies();
        this.loadPreview();
      },
      error: err => {
        this.saving.set(false);
        this.formError.set(err?.error?.message || err?.message || 'Không lưu được đơn giá.');
      }
    });
  }

  async deactivate(p: PayRatePolicy): Promise<void> {
    const ok = await this.confirm.confirm({
      type: 'warning',
      title: 'Ngừng áp dụng đơn giá',
      message: 'Các buổi dạy trong thời gian hiệu lực của đơn giá này sẽ không còn được tính tiền theo nó.',
      itemName: p.instructorName,
      details: 'Không thể bật lại đơn giá đã ngừng; hãy tạo đơn giá mới nếu cần.',
      confirmText: 'Ngừng áp dụng'
    });
    if (!ok) return;
    this.payrollApi.deactivatePolicy(p.id).subscribe({
      next: () => {
        this.toast.success('Đã ngừng áp dụng đơn giá.');
        this.loadPolicies();
        this.loadPreview();
      },
      error: err => this.toast.error(err?.error?.message || 'Không thể ngừng áp dụng đơn giá.')
    });
  }

  formatCurrency(amount: number | null | undefined): string {
    return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(Number(amount ?? 0));
  }
}
