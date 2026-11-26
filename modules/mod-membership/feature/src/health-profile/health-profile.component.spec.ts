import { TestBed } from '@angular/core/testing';
import { provideExperimentalZonelessChangeDetection } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { HealthProfile, HealthProfileApi, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { ZenConfirmService, ZenToastService } from '@yoga/platform/ui';
import { ageFrom, bmiFrom, EMPTY_HEALTH_FORM, HealthForm, HealthProfileComponent, toRequest, validateHealthForm } from './health-profile.component';

const form = (patch: Partial<HealthForm> = {}): HealthForm => ({ ...EMPTY_HEALTH_FORM, ...patch });
const today = new Date(2026, 10, 26);

describe('health form rules', () => {
  it('computes age and BMI', () => {
    expect(ageFrom('1996-11-26', today)).toBe(30);
    expect(ageFrom('1996-11-27', today)).toBe(29);
    expect(ageFrom('', today)).toBeNull();
    expect(bmiFrom(160, 56.3)).toBe(22);
    expect(bmiFrom(null, 50)).toBeNull();
  });

  it('validates like the server', () => {
    expect(validateHealthForm(form(), today)).toBeNull();
    expect(validateHealthForm(form({ dob: '2024-01-01' }), today)).toContain('Ngày sinh');
    expect(validateHealthForm(form({ heightCm: 300 }), today)).toContain('Chiều cao');
    expect(validateHealthForm(form({ weightKg: 10 }), today)).toContain('Cân nặng');
    expect(validateHealthForm(form({ isPregnant: true, pregnancyWeek: 50 }), today)).toContain('Tuần thai');
    expect(validateHealthForm(form({ emergencyContactPhone: 'abc' }), today)).toContain('điện thoại');
  });

  it('drops details that no longer apply and pregnancy for men', () => {
    const r = toRequest(form({ injuryDetails: 'đau gối', surgeryDetails: 'mổ', isPregnant: true, pregnancyWeek: 12, gender: 'MALE',
      postpartum: true, doctorClearance: 'NO', medicalNotes: '  ' }));
    expect(r).toMatchObject({ injuryDetails: null, surgeryDetails: null, isPregnant: false, pregnancyWeek: null, postpartum: false,
      doctorClearance: false, medicalNotes: null, gender: 'MALE' });
    expect(toRequest(form({ painAreas: ['KNEE'], injuryDetails: ' đau gối ', recentSurgery: true, surgeryDetails: 'mổ', isPregnant: true, pregnancyWeek: 12 })))
      .toMatchObject({ injuryDetails: 'đau gối', surgeryDetails: 'mổ', pregnancyWeek: 12, doctorClearance: null, dob: null });
  });
});

describe('HealthProfileComponent', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let assistant: Record<string, ReturnType<typeof vi.fn>>;

  const saved: HealthProfile = {
    exists: true, dob: '1995-05-20', age: 31, gender: 'FEMALE', heightCm: 160, weightKg: 55, experienceLevel: 'BEGINNER',
    preferredIntensity: 'GENTLE', goals: ['STRESS'], conditions: ['HIGH_BP'], painAreas: ['LOWER_BACK'], injuryDetails: 'Đau khi cúi',
    recentSurgery: false, surgeryDetails: null, isPregnant: false, pregnancyWeek: null, postpartum: false, medications: null, allergies: null,
    doctorClearance: true, hasInjuries: true, hasHeartOrBp: true, emergencyContactName: 'Lan', emergencyContactPhone: '0912345678',
    emergencyContactRelation: 'Chị gái', medicalNotes: null, updatedAt: '2026-11-26T07:00:00Z'
  };

  function setup(existing = false, ai = true) {
    api = {
      mine: vi.fn().mockReturnValue(of(existing ? saved : { ...saved, exists: false, dob: null, gender: null, goals: [], conditions: [], painAreas: [],
        injuryDetails: null, doctorClearance: null, emergencyContactName: null, emergencyContactRelation: null, emergencyContactPhone: null,
        heightCm: null, weightKg: null, experienceLevel: null, preferredIntensity: null })),
      save: vi.fn((req: unknown) => of({ ...saved, ...(req as object) }))
    };
    assistant = {
      status: vi.fn().mockReturnValue(of({ studentChat: ai })),
      healthConsent: vi.fn().mockReturnValue(of({ consented: false })),
      setHealthConsent: vi.fn((on: boolean) => of({ consented: on }))
    };
    TestBed.configureTestingModule({
      imports: [HealthProfileComponent],
      providers: [
        provideExperimentalZonelessChangeDetection(), provideRouter([]),
        { provide: HealthProfileApi, useValue: api }, { provide: ReportAssistantApi, useValue: assistant },
        { provide: ZenToastService, useValue: { success: vi.fn(), error: vi.fn() } },
        { provide: ZenConfirmService, useValue: { confirm: vi.fn().mockResolvedValue(true) } }
      ]
    });
    const fixture = TestBed.createComponent(HealthProfileComponent);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('shows every section and loads the saved profile', () => {
    const { page, el } = setup(true);
    for (const title of ['Thông tin cá nhân', 'Kinh nghiệm và mục tiêu tập', 'Tình trạng sức khỏe', 'Liên hệ khẩn cấp', 'Ghi chú cho huấn luyện viên']) {
      expect(el.textContent).toContain(title);
    }
    expect(page.form()).toMatchObject({ dob: '1995-05-20', conditions: ['HIGH_BP'], painAreas: ['LOWER_BACK'], doctorClearance: 'YES' });
    expect(page.bmi()).toBe(21.5);
    expect(el.querySelector('[data-field="condition"].is-active')?.textContent).toContain('Huyết áp cao');
  });

  it('chips toggle, pain details appear, pregnancy hides for men', () => {
    const { fixture, page, el } = setup();
    expect(el.querySelector('textarea[placeholder^="Mô tả thêm"]')).toBeNull();
    page.toggle('painAreas', 'KNEE');
    page.toggle('goals', 'FLEXIBILITY');
    page.toggle('goals', 'FLEXIBILITY');
    fixture.detectChanges();
    expect(page.form().painAreas).toEqual(['KNEE']);
    expect(page.form().goals).toEqual([]);
    expect(el.querySelector('textarea[placeholder^="Mô tả thêm"]')).not.toBeNull();
    expect(el.querySelector('[data-field="pregnant"]')).not.toBeNull();
    page.patch({ gender: 'MALE' });
    fixture.detectChanges();
    expect(el.querySelector('[data-field="pregnant"]')).toBeNull();
  });

  it('saves the cleaned form and refreshes from the server', () => {
    const { page } = setup();
    page.patch({ dob: '1990-01-15', gender: 'FEMALE', isPregnant: true, experienceLevel: 'NEW', emergencyContactRelation: 'Mẹ' });
    page.num('pregnancyWeek', '20');
    page.num('heightCm', '158');
    page.toggle('conditions', 'ASTHMA');
    page.save();
    expect(api['save']).toHaveBeenCalledWith(expect.objectContaining({ dob: '1990-01-15', isPregnant: true, pregnancyWeek: 20, heightCm: 158,
      conditions: ['ASTHMA'], experienceLevel: 'NEW', emergencyContactRelation: 'Mẹ', injuryDetails: null }));
    expect(page.saved()?.updatedAt).toBeTruthy();
  });

  it('does not send an invalid form and shows server errors', () => {
    const { page } = setup();
    page.patch({ emergencyContactPhone: 'không có' });
    page.save();
    expect(api['save']).not.toHaveBeenCalled();
    expect(page.error()).toContain('điện thoại');

    page.patch({ emergencyContactPhone: '' });
    api['save'].mockReturnValue(throwError(() => ({ error: { message: 'Bệnh nền không hợp lệ: X' } })));
    page.save();
    expect(page.error()).toBe('Bệnh nền không hợp lệ: X');
  });

  it('lets the student turn the AI health suggestions on from here', async () => {
    const { page } = setup();
    await page.toggleAiConsent();
    expect(assistant['setHealthConsent']).toHaveBeenCalledWith(true);
    expect(page.aiConsent()).toBe(true);
  });

  it('hides the AI section when the assistant is off', () => {
    const { el } = setup(false, false);
    expect(el.querySelector('[data-action="ai-consent"]')).toBeNull();
  });
});
