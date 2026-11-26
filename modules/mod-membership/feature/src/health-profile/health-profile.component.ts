import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import {
  ExperienceLevel,
  Gender,
  HEALTH_CONDITIONS,
  HEALTH_GOALS,
  HealthProfile,
  HealthProfileApi,
  Intensity,
  PAIN_AREAS,
  ReportAssistantApi,
  SaveHealthProfileReq
} from '@yoga/mod-membership/data-access';
import { ZEN_UI, ZenConfirmService, ZenToastService } from '@yoga/platform/ui';
import { HEALTH_CONSENT_TEXT } from '../report-assistant/report-assistant.component';

export interface HealthForm {
  dob: string;
  gender: Gender | '';
  heightCm: number | null;
  weightKg: number | null;
  experienceLevel: ExperienceLevel | '';
  preferredIntensity: Intensity | '';
  goals: string[];
  conditions: string[];
  painAreas: string[];
  injuryDetails: string;
  recentSurgery: boolean;
  surgeryDetails: string;
  isPregnant: boolean;
  pregnancyWeek: number | null;
  postpartum: boolean;
  medications: string;
  allergies: string;
  doctorClearance: 'YES' | 'NO' | '';
  emergencyContactName: string;
  emergencyContactRelation: string;
  emergencyContactPhone: string;
  medicalNotes: string;
}

export const EMPTY_HEALTH_FORM: HealthForm = {
  dob: '', gender: '', heightCm: null, weightKg: null, experienceLevel: '', preferredIntensity: '', goals: [], conditions: [],
  painAreas: [], injuryDetails: '', recentSurgery: false, surgeryDetails: '', isPregnant: false, pregnancyWeek: null, postpartum: false,
  medications: '', allergies: '', doctorClearance: '', emergencyContactName: '', emergencyContactRelation: '', emergencyContactPhone: '',
  medicalNotes: ''
};

export function fromProfile(p: HealthProfile): HealthForm {
  return {
    dob: p.dob ?? '', gender: p.gender ?? '', heightCm: p.heightCm ?? null, weightKg: p.weightKg ?? null,
    experienceLevel: p.experienceLevel ?? '', preferredIntensity: p.preferredIntensity ?? '', goals: [...(p.goals ?? [])],
    conditions: [...(p.conditions ?? [])], painAreas: [...(p.painAreas ?? [])], injuryDetails: p.injuryDetails ?? '',
    recentSurgery: !!p.recentSurgery, surgeryDetails: p.surgeryDetails ?? '', isPregnant: !!p.isPregnant, pregnancyWeek: p.pregnancyWeek ?? null,
    postpartum: !!p.postpartum, medications: p.medications ?? '', allergies: p.allergies ?? '',
    doctorClearance: p.doctorClearance == null ? '' : p.doctorClearance ? 'YES' : 'NO',
    emergencyContactName: p.emergencyContactName ?? '', emergencyContactRelation: p.emergencyContactRelation ?? '',
    emergencyContactPhone: p.emergencyContactPhone ?? '', medicalNotes: p.medicalNotes ?? ''
  };
}

/** Age in whole years on today's date, or null. */
export function ageFrom(dob: string, today = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

export function bmiFrom(heightCm: number | null, weightKg: number | null): number | null {
  if (!heightCm || !weightKg) return null;
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}

/** Checks the form like the server does and returns the first problem in Vietnamese, or null. */
export function validateHealthForm(f: HealthForm, today = new Date()): string | null {
  if (f.dob) {
    const age = ageFrom(f.dob, today);
    if (age == null || age < 5 || age > 120) return 'Ngày sinh không hợp lệ.';
  }
  if (f.heightCm != null && (f.heightCm < 50 || f.heightCm > 250)) return 'Chiều cao từ 50 đến 250 cm.';
  if (f.weightKg != null && (f.weightKg < 20 || f.weightKg > 300)) return 'Cân nặng từ 20 đến 300 kg.';
  if (f.painAreas.length && f.injuryDetails.trim().length > 500) return 'Mô tả chấn thương tối đa 500 ký tự.';
  if (f.recentSurgery && f.surgeryDetails.trim().length > 500) return 'Mô tả phẫu thuật tối đa 500 ký tự.';
  if (f.isPregnant && f.pregnancyWeek != null && (f.pregnancyWeek < 1 || f.pregnancyWeek > 45 || !Number.isInteger(f.pregnancyWeek))) {
    return 'Tuần thai là số nguyên từ 1 đến 45.';
  }
  if (f.medications.trim().length > 500) return 'Thuốc đang dùng tối đa 500 ký tự.';
  if (f.allergies.trim().length > 300) return 'Dị ứng tối đa 300 ký tự.';
  if (f.emergencyContactName.trim().length > 100) return 'Tên người liên hệ tối đa 100 ký tự.';
  if (f.emergencyContactRelation.trim().length > 50) return 'Mối quan hệ tối đa 50 ký tự.';
  const phone = f.emergencyContactPhone.trim();
  if (phone && !/^\+?[0-9 .-]{8,20}$/.test(phone)) return 'Số điện thoại liên hệ không hợp lệ.';
  if (f.medicalNotes.trim().length > 1000) return 'Ghi chú tối đa 1000 ký tự.';
  return null;
}

export function toRequest(f: HealthForm): SaveHealthProfileReq {
  const text = (s: string) => s.trim() || null;
  const male = f.gender === 'MALE';
  return {
    dob: f.dob || null,
    gender: f.gender || null,
    heightCm: f.heightCm,
    weightKg: f.weightKg,
    experienceLevel: f.experienceLevel || null,
    preferredIntensity: f.preferredIntensity || null,
    goals: f.goals,
    conditions: f.conditions,
    painAreas: f.painAreas,
    injuryDetails: f.painAreas.length ? text(f.injuryDetails) : null,
    recentSurgery: f.recentSurgery,
    surgeryDetails: f.recentSurgery ? text(f.surgeryDetails) : null,
    isPregnant: !male && f.isPregnant,
    pregnancyWeek: !male && f.isPregnant ? f.pregnancyWeek : null,
    postpartum: !male && f.postpartum,
    medications: text(f.medications),
    allergies: text(f.allergies),
    doctorClearance: f.doctorClearance === '' ? null : f.doctorClearance === 'YES',
    emergencyContactName: text(f.emergencyContactName),
    emergencyContactRelation: text(f.emergencyContactRelation),
    emergencyContactPhone: text(f.emergencyContactPhone),
    medicalNotes: text(f.medicalNotes)
  };
}

function errorMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { message?: unknown } } | null)?.error;
  return body && typeof body.message === 'string' && body.message ? body.message : fallback;
}

/**
 * Học viên tự khai hồ sơ sức khỏe: thông tin cá nhân, thể trạng, kinh nghiệm và mục tiêu tập, bệnh nền, vùng đau,
 * phẫu thuật, thai kỳ, thuốc, liên hệ khẩn cấp. Chỉ 3 cờ suy ra (chấn thương, tim/huyết áp, mang thai) dùng cho cảnh báo
 * video và, nếu học viên bật, cho trợ lý AI lọc video.
 */
@Component({
  selector: 'yoga-health-profile',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ...ZEN_UI],
  templateUrl: './health-profile.component.html',
  styleUrl: './health-profile.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class HealthProfileComponent implements OnInit {
  private readonly api = inject(HealthProfileApi);
  private readonly assistant = inject(ReportAssistantApi);
  private readonly toast = inject(ZenToastService);
  private readonly confirm = inject(ZenConfirmService);

  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly form = signal<HealthForm>({ ...EMPTY_HEALTH_FORM });
  readonly saved = signal<HealthProfile | null>(null);
  readonly aiAvailable = signal(false);
  readonly aiConsent = signal(false);
  readonly savingConsent = signal(false);

  readonly age = computed(() => ageFrom(this.form().dob));
  readonly bmi = computed(() => bmiFrom(this.form().heightCm, this.form().weightKg));
  readonly canBePregnant = computed(() => this.form().gender !== 'MALE');
  readonly today = new Date().toISOString().slice(0, 10);

  readonly goals = HEALTH_GOALS;
  readonly conditions = HEALTH_CONDITIONS;
  readonly painAreas = PAIN_AREAS;
  readonly genders = [{ value: 'FEMALE', label: 'Nữ' }, { value: 'MALE', label: 'Nam' }, { value: 'OTHER', label: 'Khác' }];
  readonly experiences: { value: ExperienceLevel; label: string }[] = [
    { value: 'NEW', label: 'Chưa tập bao giờ' }, { value: 'BEGINNER', label: 'Mới tập (< 6 tháng)' },
    { value: 'INTERMEDIATE', label: 'Tập đều (6 tháng – 2 năm)' }, { value: 'ADVANCED', label: 'Thành thạo (> 2 năm)' }
  ];
  readonly intensities: { value: Intensity; label: string }[] = [
    { value: 'GENTLE', label: 'Nhẹ nhàng' }, { value: 'MODERATE', label: 'Vừa phải' }, { value: 'STRONG', label: 'Mạnh' }
  ];
  readonly consentText = HEALTH_CONSENT_TEXT;

  ngOnInit(): void {
    this.api.mine().subscribe({
      next: p => {
        this.loading.set(false);
        this.saved.set(p);
        this.form.set(p ? fromProfile(p) : { ...EMPTY_HEALTH_FORM });
      },
      error: err => {
        this.loading.set(false);
        this.error.set(errorMessage(err, 'Không tải được hồ sơ sức khỏe.'));
      }
    });
    this.assistant.status().subscribe({
      next: s => {
        this.aiAvailable.set(!!s?.studentChat);
        if (s?.studentChat) this.assistant.healthConsent().subscribe({ next: c => this.aiConsent.set(!!c?.consented), error: () => undefined });
      },
      error: () => this.aiAvailable.set(false)
    });
  }

  patch(p: Partial<HealthForm>): void {
    this.form.update(f => ({ ...f, ...p }));
  }

  /** Number inputs: empty → null. */
  num(key: 'heightCm' | 'weightKg' | 'pregnancyWeek', value: string | number | null): void {
    const n = value === '' || value == null ? null : Number(value);
    this.patch({ [key]: n == null || Number.isNaN(n) ? null : n } as Partial<HealthForm>);
  }

  toggle(key: 'goals' | 'conditions' | 'painAreas', code: string): void {
    this.form.update(f => {
      const list = f[key];
      return { ...f, [key]: list.includes(code) ? list.filter(c => c !== code) : [...list, code] };
    });
  }

  save(): void {
    if (this.saving()) return;
    const problem = validateHealthForm(this.form());
    if (problem) {
      this.error.set(problem);
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.api.save(toRequest(this.form())).subscribe({
      next: p => {
        this.saving.set(false);
        this.saved.set(p);
        this.form.set(fromProfile(p));
        this.toast.success('Đã lưu hồ sơ sức khỏe.');
      },
      error: err => {
        this.saving.set(false);
        this.error.set(errorMessage(err, 'Không lưu được hồ sơ sức khỏe.'));
      }
    });
  }

  async toggleAiConsent(): Promise<void> {
    if (this.savingConsent()) return;
    const next = !this.aiConsent();
    if (next) {
      const ok = await this.confirm.confirm({ title: 'Gợi ý theo sức khỏe', message: this.consentText, confirmText: 'Đồng ý và bật', type: 'info' });
      if (!ok) return;
    }
    this.savingConsent.set(true);
    this.assistant.setHealthConsent(next).subscribe({
      next: c => { this.savingConsent.set(false); this.aiConsent.set(!!c?.consented); },
      error: err => { this.savingConsent.set(false); this.error.set(errorMessage(err, 'Không lưu được lựa chọn.')); }
    });
  }
}
