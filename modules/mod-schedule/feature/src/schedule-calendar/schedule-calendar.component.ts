import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AuthService } from '@yoga/platform/auth';
import { ZenConfirmService, ZenToastService } from '@yoga/platform/api';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { ZEN_UI, ZenTabItem, ZenTone } from '@yoga/platform/ui';
import { FormsModule } from '@angular/forms';
import { isInOnlineJoinWindow, ONLINE_JOIN_LEAD_MINUTES, onlineJoinOpensAt, openOnlineJoin } from '../online-classes/online-join';
import {
  AttendanceMode,
  BookingApi,
  BranchItem,
  ClassSchedule,
  CreateBookingReq,
  OnlineClassApi,
  ScheduleApi,
  StudentBookingDetail,
  StudentPassItem,
  StudentWaitlistResp,
  WaitlistApi,
  WaitlistJoinReq
} from '@yoga/mod-schedule/data-access';

/** One seat type of a hybrid class as offered in the booking / waitlist modal. */
export interface SeatChoice {
  mode: AttendanceMode;
  label: string;
  booked: number;
  capacity: number;
  /** The selected pass may take this seat type. */
  allowed: boolean;
  /** No free seat of this type left. */
  full: boolean;
  /** Not selectable in the current modal (booking: full or not allowed; waitlist: not full or not allowed). */
  disabled: boolean;
  hint: string;
}

const SEAT_TYPES: AttendanceMode[] = ['IN_PERSON', 'ONLINE'];

@Component({
  selector: 'yoga-schedule-calendar',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ...ZEN_UI],
  templateUrl: './schedule-calendar.component.html',
  styleUrls: ['./schedule-calendar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ScheduleCalendarComponent implements OnInit {
  private readonly scheduleApi = inject(ScheduleApi);
  private readonly bookingApi = inject(BookingApi);
  private readonly waitlistApi = inject(WaitlistApi);
  private readonly confirmService = inject(ZenConfirmService);
  private readonly toast = inject(ZenToastService);
  private readonly onlineApi = inject(OnlineClassApi);
  private readonly destroyRef = inject(DestroyRef);

  /** Students may enter an online class this many minutes before it starts (backend: yoga.online.join-window-minutes). */
  static readonly JOIN_LEAD_MINUTES = ONLINE_JOIN_LEAD_MINUTES;
  /** Ticks every 30 s so the join button appears without reloading. */
  readonly now = signal(Date.now());
  readonly joiningBookingId = signal<string | null>(null);

  protected readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  /** Class to open the booking dialog for, from ?book=<scheduleId> (the AI assistant's "Đặt chỗ" button). */
  private pendingBookId: string | null = null;
  private passesLoaded = false;
  private schedulesLoaded = false;
  get currentStudentId(): string { return this.auth.currentUserId() ?? ''; }
  readonly defaultBranchId = '';
  private scheduleRequest = 0;

  onBranchChange(id: string): void {
    this.selectedBranch.set(id);
    this.loadSchedules();
  }

  protected readonly bookingPassOptions = computed(() => {
    const list = this.eligiblePasses(this.bookingModalSchedule());
    return list.map(pass => ({
      value: pass.id,
      label: `Thẻ ${pass.membershipCode}`,
      sublabel: `Còn ${pass.remainingSessions !== null && pass.remainingSessions !== undefined ? pass.remainingSessions : '∞'} buổi`
    }));
  });

  protected readonly waitlistPassOptions = computed(() => {
    const list = this.eligiblePasses(this.waitlistModalSchedule());
    return list.map(pass => ({
      value: pass.id,
      label: `Thẻ ${pass.membershipCode}`,
      sublabel: `Còn ${pass.remainingSessions !== null && pass.remainingSessions !== undefined ? pass.remainingSessions : '∞'} buổi`
    }));
  });

  // State Signals
  readonly activeTab = signal<'calendar' | 'my-bookings'>('calendar');
  readonly branches = signal<BranchItem[]>([]);
  readonly branchOptions = computed<Array<{ id: string; name: string }>>(() => [
    { id: '', name: 'Tất cả cơ sở' },
    ...this.branches()
  ]);
  readonly schedules = signal<ClassSchedule[]>([]);
  readonly myBookings = signal<StudentBookingDetail[]>([]);
  readonly myWaitlists = signal<StudentWaitlistResp[]>([]);
  readonly studentPasses = signal<StudentPassItem[]>([]);
  readonly isLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly successMessage = signal<string | null>(null);

  // Filter Signals
  readonly selectedBranch = signal<string>(this.defaultBranchId);
  readonly selectedCategory = signal<string>('ALL');
  readonly selectedDate = signal<string>('ALL');
  readonly searchQuery = signal<string>('');

  // Booking Modal State
  readonly bookingModalSchedule = signal<ClassSchedule | null>(null);
  readonly waitlistModalSchedule = signal<ClassSchedule | null>(null);
  readonly selectedPassId = signal<string>('');
  readonly selectedMatNumber = signal<number>(1);
  /** Seat chosen for a HYBRID class (studio or online); unused for other classes. */
  readonly selectedAttendanceMode = signal<AttendanceMode | null>(null);

  readonly bookingSeatChoices = computed(() => this.seatChoices(this.bookingModalSchedule(), this.selectedPassId(), 'booking'));
  readonly waitlistSeatChoices = computed(() => this.seatChoices(this.waitlistModalSchedule(), this.selectedPassId(), 'waitlist'));
  readonly isSubmittingBooking = signal(false);
  readonly isSubmittingWaitlist = signal(false);

  // Month & Day Calendar State
  readonly currentMonth = signal<Date>(new Date());

  readonly currentMonthLabel = computed(() => {
    const d = this.currentMonth();
    return `Tháng ${d.getMonth() + 1}/${d.getFullYear()}`;
  });

  readonly monthDays = computed(() => {
    const monthDate = this.currentMonth();
    const year = monthDate.getFullYear();
    const month = monthDate.getMonth();

    const list = this.schedules().filter(s => s.status === 'SCHEDULED' && Date.parse(s.startTime) > Date.now());
    const scheduleCountMap = new Map<string, number>();
    for (const s of list) {
      const dateKey = s.startTime.substring(0, 10);
      scheduleCountMap.set(dateKey, (scheduleCountMap.get(dateKey) || 0) + 1);
    }

    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

    const numDays = new Date(year, month + 1, 0).getDate();
    const shortDays = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
    const fullDays = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

    const days = [];
    for (let day = 1; day <= numDays; day++) {
      const d = new Date(year, month, day);
      const dayStr = String(day).padStart(2, '0');
      const monthStr = String(month + 1).padStart(2, '0');
      const isoDate = `${year}-${monthStr}-${dayStr}`;
      const isToday = isoDate === todayStr;
      const count = scheduleCountMap.get(isoDate) || 0;

      days.push({
        isoDate,
        dayNumber: dayStr,
        dayName: shortDays[d.getDay()],
        fullDayName: fullDays[d.getDay()],
        isToday,
        count
      });
    }

    return days;
  });

  prevMonth(): void {
    const d = new Date(this.currentMonth());
    d.setMonth(d.getMonth() - 1);
    this.currentMonth.set(d);
  }

  nextMonth(): void {
    const d = new Date(this.currentMonth());
    d.setMonth(d.getMonth() + 1);
    this.currentMonth.set(d);
  }

  // Available unique dates for day picker
  readonly availableDates = computed(() => {
    const list = this.schedules().filter(s => s.status === 'SCHEDULED' && Date.parse(s.startTime) > Date.now());
    const dateMap = new Map<string, number>();

    for (const s of list) {
      const dateKey = s.startTime.substring(0, 10);
      dateMap.set(dateKey, (dateMap.get(dateKey) || 0) + 1);
    }

    const sortedDateKeys = Array.from(dateMap.keys()).sort();
    const todayStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

    return sortedDateKeys.map(dateKey => {
      const d = new Date(dateKey + 'T00:00:00');
      const shortDays = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];
      const fullDays = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
      const isToday = dateKey === todayStr;
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');

      return {
        isoDate: dateKey,
        dayName: isToday ? 'Hôm nay' : shortDays[d.getDay()],
        fullDayName: isToday ? 'Hôm nay' : fullDays[d.getDay()],
        dateStr: `${day}/${month}`,
        isToday,
        count: dateMap.get(dateKey) || 0
      };
    });
  });

  // Filtered schedules
  readonly filteredSchedules = computed(() => {
    const list = this.schedules();
    const cat = this.selectedCategory();
    const date = this.selectedDate();
    const query = this.searchQuery().trim().toLowerCase();
    const branch = this.selectedBranch();

    return list.filter(s => {
      if (s.status !== 'SCHEDULED' || Date.parse(s.startTime) <= Date.now()) {
        return false;
      }
      if (branch && s.branchId && s.branchId !== branch) {
        return false;
      }
      if (cat !== 'ALL' && !s.className.toLowerCase().includes(cat.toLowerCase())) {
        return false;
      }
      if (date !== 'ALL') {
        const sDate = s.startTime.substring(0, 10);
        if (sDate !== date) return false;
      }
      if (query) {
        const matchName = s.className?.toLowerCase().includes(query);
        const matchTeacher = s.instructorName?.toLowerCase().includes(query);
        const matchRoom = s.roomName?.toLowerCase().includes(query);
        const matchBranch = s.branchName?.toLowerCase().includes(query);
        if (!matchName && !matchTeacher && !matchRoom && !matchBranch) return false;
      }
      return true;
    });
  });

  readonly tabs = computed<ZenTabItem[]>(() => [
    { key: 'calendar', label: 'Thời khóa biểu lớp', icon: 'calendar' },
    { key: 'my-bookings', label: 'Lịch đã đặt của tôi', icon: 'ticket', count: this.upcomingBookingCount() > 0 ? this.upcomingBookingCount() : null }
  ]);

  readonly categories = [
    { key: 'ALL', label: 'Tất cả bộ môn' },
    { key: 'Hatha', label: 'Hatha' },
    { key: 'Vinyasa', label: 'Vinyasa Flow' },
    { key: 'Yin', label: 'Yin & Chuông' },
    { key: 'Ashtanga', label: 'Ashtanga' }
  ];

  setTab(key: string): void {
    this.activeTab.set(key as 'calendar' | 'my-bookings');
  }

  // Upcoming confirmed bookings count
  readonly upcomingBookingCount = computed(() => {
    return this.myBookings().filter(b => b.status === 'CONFIRMED').length;
  });

  // Active waitlists count
  readonly activeWaitlistCount = computed(() => {
    return this.myWaitlists().filter(w => w.status === 'WAITING').length;
  });

  ngOnInit(): void {
    this.pendingBookId = this.route.snapshot.queryParamMap.get('book');
    const timer = setInterval(() => this.now.set(Date.now()), 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
    this.loadBranches();
    this.loadStudentPasses();
    this.loadSchedules();
    this.loadMyBookings();
    this.loadMyWaitlists();
  }

  loadBranches(): void {
    this.scheduleApi.getBranches().subscribe({
      next: (data) => {
        this.branches.set(data || []);
      },
      error: (err) => {
        this.errorMessage.set(err?.error?.message || 'Không thể tải danh sách chi nhánh từ cơ sở dữ liệu');
      }
    });
  }

  loadStudentPasses(): void {
    if (!this.auth.isStudent()) return;
    this.scheduleApi.getStudentMemberships(this.currentStudentId).subscribe({
      next: (passes) => {
        this.studentPasses.set((passes || []).filter(p => p.status === 'ACTIVE' && (p.remainingSessions == null || p.remainingSessions > 0)));
        this.selectedPassId.set(this.studentPasses()[0]?.id ?? '');
        this.passesLoaded = true;
        this.openPendingBooking();

      },
      error: () => {
        this.studentPasses.set([]);
        this.passesLoaded = true;
        this.errorMessage.set("Không tải được thẻ tập. Hãy thử lại trước khi đặt chỗ.");
      }
    });
  }

  loadSchedules(): void {
    this.isLoading.set(true);
    this.errorMessage.set(null);

    const version = ++this.scheduleRequest;
    this.scheduleApi.getSchedules(this.selectedBranch() || undefined).subscribe({
      next: (data) => {
        if (version !== this.scheduleRequest) return;
        this.schedules.set(data || []);
        if (data && data.length > 0) {
          const firstUpcoming = data.find(s => Date.parse(s.startTime) > Date.now());
          if (firstUpcoming) {
            this.currentMonth.set(new Date(firstUpcoming.startTime));
          }
        }
        this.isLoading.set(false);
        this.schedulesLoaded = true;
        this.openPendingBooking();
      },
      error: (err) => {
        if (version !== this.scheduleRequest) return;
        this.isLoading.set(false);
        this.schedules.set([]);
        this.errorMessage.set(err?.error?.message || 'Không thể kết nối máy chủ để tải lịch học');
      }
    });
  }

  loadMyBookings(): void {
    if (!this.auth.isStudent()) return;
    this.bookingApi.getStudentBookingDetails(this.currentStudentId).subscribe({
      next: (list) => {
        this.myBookings.set(list || []);
      },
      error: () => {
        this.myBookings.set([]);
        this.errorMessage.set("Không tải được lịch đã đặt.");
      }
    });
  }

  loadMyWaitlists(): void {
    if (!this.auth.isStudent()) return;
    this.waitlistApi.getStudentWaitlists(this.currentStudentId).subscribe({
      next: (list) => {
        this.myWaitlists.set(list || []);
      },
      error: () => {
        this.myWaitlists.set([]);
        this.errorMessage.set("Không tải được hàng chờ.");
      }
    });
  }

  /**
   * Once both the schedule and the student's passes are loaded, opens the usual booking dialog for ?book=<id>.
   * The student still picks the pass and confirms; nothing is booked here.
   */
  private openPendingBooking(): void {
    const id = this.pendingBookId;
    if (!id || !this.schedulesLoaded || this.isLoading() || !this.passesLoaded) return;
    this.pendingBookId = null;
    void this.router.navigate([], { relativeTo: this.route, queryParams: { book: null }, queryParamsHandling: 'merge', replaceUrl: true });
    if (!this.auth.isStudent()) return;
    const schedule = this.schedules().find(s => s.id === id);
    if (!schedule || Date.parse(schedule.startTime) <= Date.now()) {
      this.toast.error('Không tìm thấy buổi học này trong lịch sắp tới. Có thể lớp đã bắt đầu hoặc bị hủy.');
      return;
    }
    this.currentMonth.set(new Date(schedule.startTime));
    this.openBookingModal(schedule);
  }

  canBookSchedule(schedule: ClassSchedule): boolean {
    if (schedule.courseClassId) return false;
    if (!this.auth.isStudent()) return false;
    return this.eligiblePasses(schedule).length > 0;
  }

  isDifferentBranchOnly(schedule: ClassSchedule): boolean {
    if (!this.auth.isStudent()) return false;
    if (this.canBookSchedule(schedule)) return false;
    // Student has active passes, but none eligible for this schedule (e.g. single-branch at another branch)
    return this.studentPasses().some(p => p.status === 'ACTIVE');
  }

  openBookingModal(schedule: ClassSchedule): void {
    if (!this.auth.isStudent()) { this.errorMessage.set('Đăng nhập tài khoản học viên để đặt chỗ.'); return; }
    if (!this.canBookSchedule(schedule)) {
      this.toast.error('Lớp học thuộc cơ sở khác. Thẻ tập đơn cơ sở của bạn không áp dụng tại cơ sở này.');
      return;
    }
    if (this.hasTimeConflict(schedule)) {
      this.alertConflict(schedule);
      return;
    }
    this.bookingModalSchedule.set(schedule);
    const passes = this.eligiblePasses(schedule);
    const pass = passes.find(p => this.bookableSeats(schedule, p).length > 0) ?? passes[0];
    this.selectedPassId.set(pass?.id ?? '');
    this.selectedMatNumber.set(1);
    this.selectedAttendanceMode.set(this.defaultSeat(schedule, pass?.id ?? '', 'booking'));
    this.errorMessage.set(null);
    this.successMessage.set(null);
  }

  closeBookingModal(): void {
    if (this.isSubmittingBooking()) return;
    this.bookingModalSchedule.set(null);
  }

  openWaitlistModal(schedule: ClassSchedule): void {
    if (!this.auth.isStudent()) { this.errorMessage.set('Đăng nhập tài khoản học viên để tham gia hàng chờ.'); return; }
    if (!this.canBookSchedule(schedule)) {
      this.toast.error('Lớp học thuộc cơ sở khác. Thẻ tập đơn cơ sở của bạn không áp dụng tại cơ sở này.');
      return;
    }
    if (this.hasTimeConflict(schedule)) {
      this.alertConflict(schedule);
      return;
    }
    this.waitlistModalSchedule.set(schedule);
    const passes = this.eligiblePasses(schedule);
    this.selectedPassId.set(passes[0]?.id ?? '');
    this.selectedAttendanceMode.set(this.defaultSeat(schedule, passes[0]?.id ?? '', 'waitlist'));
    this.errorMessage.set(null);
    this.successMessage.set(null);
  }

  closeWaitlistModal(): void {
    if (this.isSubmittingWaitlist()) return;
    this.waitlistModalSchedule.set(null);
  }

  submitBooking(): void {
    const schedule = this.bookingModalSchedule();
    const passId = this.selectedPassId();
    if (!schedule || !passId || !this.auth.isStudent() || this.isSubmittingBooking() || this.isSubmittingWaitlist()) return;

    if (!this.canBookSchedule(schedule)) {
      this.toast.error('Lớp học thuộc cơ sở khác. Thẻ tập đơn cơ sở của bạn không áp dụng tại cơ sở này.');
      return;
    }

    if (this.hasTimeConflict(schedule)) {
      this.alertConflict(schedule);
      return;
    }

    const seat = this.selectedAttendanceMode();
    if (this.isHybrid(schedule)) {
      const choice = this.bookingSeatChoices().find(c => c.mode === seat);
      if (!choice || choice.disabled) {
        this.errorMessage.set('Lớp hybrid: vui lòng chọn học tại phòng hoặc học online (loại chỗ còn trống).');
        return;
      }
    }

    this.isSubmittingBooking.set(true);
    this.errorMessage.set(null);

    const req: CreateBookingReq = {
      scheduleId: schedule.id,
      studentId: this.currentStudentId,
      membershipId: passId
    };
    if (this.isHybrid(schedule) && seat) req.attendanceMode = seat;
    const onlineSeat = this.isOnline(schedule) || (this.isHybrid(schedule) && seat === 'ONLINE');

    this.bookingApi.createBooking(req).subscribe({
      next: (booking) => {
        this.isSubmittingBooking.set(false);
        this.closeBookingModal();
        this.successMessage.set(onlineSeat
          ? `Đặt chỗ lớp online thành công! Mã booking: ${booking.bookingCode}. Nút "Vào lớp" sẽ mở trong mục Lịch đã đặt từ ${ScheduleCalendarComponent.JOIN_LEAD_MINUTES} phút trước giờ học.`
          : `Đặt chỗ thành công! Mã booking: ${booking.bookingCode}. Vị trí thảm số ${booking.matNumber ?? 'được sắp xếp tại phòng'}. Hệ thống đã giữ 1 lượt tập.`);

        // Nạp lại dữ liệu đồng bộ từ Database
        this.loadStudentPasses();
        this.loadMyBookings();
        this.loadSchedules();
      },
      error: (err) => {
        this.isSubmittingBooking.set(false);
        const msg = err?.error?.message || err?.message || 'Không thể đặt chỗ. Thẻ tập không hợp lệ hoặc đã kín chỗ.';
        this.errorMessage.set(msg);
      }
    });
  }

  submitWaitlist(): void {
    const schedule = this.waitlistModalSchedule();
    const passId = this.selectedPassId();
    if (!schedule || !passId || !this.auth.isStudent() || this.isSubmittingBooking() || this.isSubmittingWaitlist()) return;

    if (!this.canBookSchedule(schedule)) {
      this.toast.error('Lớp học thuộc cơ sở khác. Thẻ tập đơn cơ sở của bạn không áp dụng tại cơ sở này.');
      return;
    }

    if (this.hasTimeConflict(schedule)) {
      this.alertConflict(schedule);
      return;
    }

    const seat = this.selectedAttendanceMode();
    if (this.isHybrid(schedule)) {
      const choice = this.waitlistSeatChoices().find(c => c.mode === seat);
      if (!choice || choice.disabled) {
        this.errorMessage.set('Lớp hybrid: vui lòng chọn loại chỗ (tại phòng hoặc online) đã kín để vào hàng chờ.');
        return;
      }
    }

    this.isSubmittingWaitlist.set(true);
    this.errorMessage.set(null);

    const req: WaitlistJoinReq = {
      scheduleId: schedule.id,
      studentId: this.currentStudentId,
      membershipId: passId
    };
    if (this.isHybrid(schedule) && seat) req.attendanceMode = seat;

    this.waitlistApi.joinWaitlist(req).subscribe({
      next: (res) => {
        this.isSubmittingWaitlist.set(false);
        this.closeWaitlistModal();
        this.successMessage.set(`Đã đăng ký vào hàng chờ thành công! Bạn đang ở vị trí #${res.queuePosition}. Khi có học viên hủy chỗ, hệ thống sẽ tự động đôn bạn lên và giữ chỗ.`);
        this.loadMyWaitlists();
        this.loadSchedules();
      },
      error: (err) => {
        this.isSubmittingWaitlist.set(false);
        const msg = err?.error?.message || err?.message || 'Không thể đăng ký hàng chờ. Vui lòng kiểm tra lại thẻ tập.';
        this.errorMessage.set(msg);
      }
    });
  }

  async cancelWaitlist(item: StudentWaitlistResp): Promise<void> {
    if (this.isLoading()) return;

    const confirmed = await this.confirmService.confirmCancel({
      title: 'Rút Khỏi Hàng Chờ',
      itemName: `Lớp ${item.className}`,
      details: 'Bạn sẽ rời khỏi danh sách chờ của ca học này.',
      confirmText: 'Xác Nhận Rút'
    });

    if (!confirmed) {
      return;
    }

    this.isLoading.set(true);
    this.waitlistApi.cancelWaitlist(item.id, this.currentStudentId).subscribe({
      next: () => {
        this.isLoading.set(false);
        this.toast.success(`Đã rút khỏi hàng chờ lớp ${item.className}.`);
        this.loadMyWaitlists();
        this.loadSchedules();
      },
      error: (err) => {
        this.isLoading.set(false);
        this.toast.error(err?.error?.message || 'Không thể rút khỏi hàng chờ.');
      }
    });
  }

  async cancelBooking(booking: StudentBookingDetail): Promise<void> {
    const confirmed = await this.confirmService.confirmCancel({
      title: 'Xác Nhận Hủy Đặt Chỗ',
      itemName: `Mã ${booking.bookingCode} - Lớp ${booking.className}`,
      details: 'Hệ thống sẽ tự động hoàn trả 1 lượt tập vào thẻ của bạn và chuyển suất cho học viên chờ (nếu có).',
      confirmText: 'Hủy Đặt Chỗ'
    });

    if (!confirmed) {
      return;
    }

    this.isLoading.set(true);
    this.bookingApi.cancelBooking(booking.id, 'Học viên hủy trên ứng dụng').subscribe({
      next: () => {
        this.isLoading.set(false);
        this.toast.success(`Đã hủy đặt chỗ ${booking.bookingCode}. Hệ thống đã tự động hoàn trả 1 lượt tập vào thẻ của bạn.`);
        this.loadStudentPasses();
        this.loadMyBookings();
        this.loadSchedules();
        this.loadMyWaitlists();
      },
      error: (err) => {
        this.isLoading.set(false);
        this.toast.error(err?.error?.message || 'Không thể hủy đặt chỗ.');
      }
    });
  }

  eligiblePasses(schedule: ClassSchedule | null): StudentPassItem[] {
    if (!schedule) return [];
    return this.studentPasses().filter(p => this.passSeats(schedule, p).length > 0);
  }

  /**
   * Seat types a pass may take in a class, ignoring how full it is. Hybrid classes follow the seat:
   * an online seat accepts every active pass (any branch, ONLINE scope included); a studio seat needs a
   * studio pass of the class's branch or an all-branches pass. Other classes have one implied seat.
   */
  passSeats(schedule: ClassSchedule, p: StudentPassItem): AttendanceMode[] {
    if (!this.isUsablePassOn(schedule, p)) return [];
    if (this.isHybrid(schedule)) {
      return SEAT_TYPES.filter(seat => seat === 'ONLINE' || this.passTakesStudioSeat(schedule, p));
    }
    // Online passes are only for online classes; online classes accept passes of every branch.
    if (this.isOnline(schedule)) return ['ONLINE'];
    return this.passTakesStudioSeat(schedule, p) ? ['IN_PERSON'] : [];
  }

  private passTakesStudioSeat(schedule: ClassSchedule, p: StudentPassItem): boolean {
    if (p.accessScope === 'ONLINE') return false;
    return p.isAllBranches || !schedule.branchId || p.registeredBranchId === schedule.branchId;
  }

  private isUsablePassOn(schedule: ClassSchedule, p: StudentPassItem): boolean {
    let date = '';
    try {
      if (schedule.startTime) {
        date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(schedule.startTime));
      }
    } catch {
      date = '';
    }
    if (p.status !== 'ACTIVE' || (p.remainingSessions != null && p.remainingSessions <= 0)) {
      return false;
    }
    if (date) {
      if (p.startDate && p.startDate > date) return false;
      if (p.endDate && p.endDate < date) return false;
    }
    return true;
  }

  /** Whether a seat type of the class still has a free seat. */
  seatFree(schedule: ClassSchedule, seat: AttendanceMode): boolean {
    if (this.isHybrid(schedule) && seat === 'ONLINE') return this.onlineSeatsLeft(schedule) > 0;
    return schedule.availableSlots > 0;
  }

  onlineSeatsLeft(schedule: ClassSchedule): number {
    return Math.max(0, (schedule.onlineCapacity ?? 0) - (schedule.onlineBookedCount ?? 0));
  }

  /** Seat types the pass can book right now (allowed and not full). */
  bookableSeats(schedule: ClassSchedule, p: StudentPassItem): AttendanceMode[] {
    return this.passSeats(schedule, p).filter(seat => this.seatFree(schedule, seat));
  }

  /** The card offers booking when some eligible pass has a free seat it may take; otherwise the waitlist. */
  /** Some seat of any type is still free (for hybrid classes: studio or online). */
  hasFreeSeatAny(schedule: ClassSchedule): boolean {
    return this.isHybrid(schedule) ? this.seatFree(schedule, 'IN_PERSON') || this.seatFree(schedule, 'ONLINE') : schedule.availableSlots > 0;
  }

  hasBookableSeat(schedule: ClassSchedule): boolean {
    if (!this.isHybrid(schedule)) return schedule.availableSlots > 0;
    return this.eligiblePasses(schedule).some(p => this.bookableSeats(schedule, p).length > 0);
  }

  seatChoices(schedule: ClassSchedule | null, passId: string, purpose: 'booking' | 'waitlist'): SeatChoice[] {
    if (!schedule || !this.isHybrid(schedule)) return [];
    const pass = this.studentPasses().find(p => p.id === passId);
    const allowedSeats = pass ? this.passSeats(schedule, pass) : [];
    return SEAT_TYPES.map(mode => {
      const studio = mode === 'IN_PERSON';
      const booked = studio ? schedule.bookedCount : (schedule.onlineBookedCount ?? 0);
      const capacity = studio ? schedule.maxCapacity : (schedule.onlineCapacity ?? 0);
      const allowed = allowedSeats.includes(mode);
      const full = !this.seatFree(schedule, mode);
      const disabled = !allowed || (purpose === 'booking' ? full : !full);
      let hint: string;
      if (!allowed) {
        hint = pass?.accessScope === 'ONLINE' ? 'Thẻ online chỉ học online' : 'Thẻ đơn cơ sở khác: chỉ học online';
      } else if (purpose === 'booking') {
        hint = full ? 'Đã kín chỗ' : `Còn ${capacity - booked} chỗ`;
      } else {
        hint = full ? 'Đã kín · nhận hàng chờ' : 'Còn chỗ trống, hãy đặt chỗ';
      }
      return { mode, label: studio ? 'Học tại phòng' : 'Học online', booked, capacity, allowed, full, disabled, hint };
    });
  }

  private defaultSeat(schedule: ClassSchedule, passId: string, purpose: 'booking' | 'waitlist'): AttendanceMode | null {
    return this.seatChoices(schedule, passId, purpose).find(c => !c.disabled)?.mode ?? null;
  }

  /** Changing the pass may change which seat types it can take (e.g. an online pass). */
  onModalPassChange(passId: string, purpose: 'booking' | 'waitlist'): void {
    this.selectedPassId.set(passId);
    const schedule = purpose === 'booking' ? this.bookingModalSchedule() : this.waitlistModalSchedule();
    if (!schedule || !this.isHybrid(schedule)) return;
    const choices = this.seatChoices(schedule, passId, purpose);
    if (!choices.some(c => c.mode === this.selectedAttendanceMode() && !c.disabled)) {
      this.selectedAttendanceMode.set(choices.find(c => !c.disabled)?.mode ?? null);
    }
  }

  selectSeat(choice: SeatChoice): void {
    if (!choice.disabled) this.selectedAttendanceMode.set(choice.mode);
  }

  isOnline(item: { deliveryMode?: string } | null | undefined): boolean {
    return item?.deliveryMode === 'ONLINE';
  }

  isHybrid(item: { deliveryMode?: string } | null | undefined): boolean {
    return item?.deliveryMode === 'HYBRID';
  }

  /** The booking is attended on Zoom: an online class, or the online seat of a hybrid class. */
  isOnlineSeat(b: StudentBookingDetail): boolean {
    return this.isOnline(b) || (this.isHybrid(b) && b.attendanceMode === 'ONLINE');
  }

  /** Join opens shortly before class and stays open until it ends, so a dropped connection can rejoin. */
  canJoinOnline(b: StudentBookingDetail): boolean {
    if (!this.isOnlineSeat(b) || (b.status !== 'CONFIRMED' && b.status !== 'ATTENDED')) return false;
    return isInOnlineJoinWindow(b.startTime, b.endTime, this.now());
  }

  isUpcoming(b: StudentBookingDetail): boolean {
    return this.now() < Date.parse(b.startTime);
  }

  joinOpensLabel(b: StudentBookingDetail): string {
    return this.formatTime(onlineJoinOpensAt(b.startTime).toISOString());
  }

  joinOnline(b: StudentBookingDetail): void {
    if (this.joiningBookingId()) return;
    this.joiningBookingId.set(b.id);
    openOnlineJoin(this.onlineApi.join(b.id), {
      joined: () => {
        this.joiningBookingId.set(null);
        if (b.status === 'CONFIRMED') {
          this.toast.success(`Đã điểm danh lớp ${b.className}. Chúc bạn buổi tập vui vẻ!`);
          this.loadMyBookings();
        }
      },
      failed: (err) => {
        this.joiningBookingId.set(null);
        this.toast.error(err?.error?.message || 'Không thể vào lớp online. Vui lòng thử lại.');
      }
    });
  }

  isBooked(scheduleId: string): boolean {
    return this.myBookings().some(b => b.scheduleId === scheduleId && b.status === 'CONFIRMED');
  }

  getWaitingItem(scheduleId: string): StudentWaitlistResp | undefined {
    return this.myWaitlists().find(w => w.scheduleId === scheduleId && w.status === 'WAITING');
  }

  hasTimeConflict(schedule: ClassSchedule): boolean {
    return !!this.getConflictingBooking(schedule);
  }

  getConflictingBooking(schedule: ClassSchedule): StudentBookingDetail | undefined {
    const targetStart = new Date(schedule.startTime).getTime();
    const targetEnd = new Date(schedule.endTime).getTime();

    return this.myBookings().find(b => {
      if (b.status !== 'CONFIRMED' || b.scheduleId === schedule.id) {
        return false;
      }
      const existingStart = new Date(b.startTime).getTime();
      const existingEnd = new Date(b.endTime).getTime();
      return targetStart < existingEnd && targetEnd > existingStart;
    });
  }

  formatTime(iso: string): string {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      return new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit'
      }).format(d);
    } catch {
      return '';
    }
  }

  getInitials(name?: string): string {
    if (!name) return 'HL';
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  getDurationMinutes(start: string, end: string): number {
    try {
      const diff = new Date(end).getTime() - new Date(start).getTime();
      return Math.max(0, Math.round(diff / (1000 * 60)));
    } catch {
      return 60;
    }
  }

  formatDateLabel(iso: string): string {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const days = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
      const dayName = days[d.getDay()];
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${dayName}, ${day}/${month}/${year}`;
    } catch {
      return '';
    }
  }

  getCategoryBadge(className: string): { label: string; type: string } {
    const lower = (className || '').toLowerCase();
    if (lower.includes('hatha')) return { label: 'Hatha Yoga', type: 'hatha' };
    if (lower.includes('vinyasa')) return { label: 'Vinyasa Flow', type: 'vinyasa' };
    if (lower.includes('yin') || lower.includes('chuông')) return { label: 'Yin & Chuông', type: 'yin' };
    if (lower.includes('ashtanga')) return { label: 'Ashtanga', type: 'ashtanga' };
    return { label: 'Zen Yoga', type: 'zen' };
  }

  categoryTone(type: string): ZenTone {
    return ({ hatha: 'primary', vinyasa: 'info', yin: 'neutral', ashtanga: 'warning' } as Record<string, ZenTone>)[type] ?? 'success';
  }

  bookingTone(status: string): ZenTone {
    return ({ CONFIRMED: 'success', ATTENDED: 'info', CANCELLED: 'neutral', WAITING: 'warning', CONVERTED: 'success' } as Record<string, ZenTone>)[status] ?? 'neutral';
  }

  alertConflict(schedule: ClassSchedule): void {
    const conflict = this.getConflictingBooking(schedule);
    const timeRange = conflict
      ? `(${this.formatTime(conflict.startTime)} - ${this.formatTime(conflict.endTime)}: ${conflict.className})`
      : '';
    const msg = `Bạn đã có ca học khác trong cùng khung giờ ${timeRange}. Vui lòng chọn ca học khác hoặc hủy lịch đã đặt trước đó.`;
    this.errorMessage.set(msg);
    this.toast.error(msg);
  }
}

