import { inject, Injectable } from '@angular/core';
import { ApiClient } from '@yoga/platform/api';
import { Observable } from 'rxjs';

export type Gender = 'MALE' | 'FEMALE' | 'OTHER';
export type ExperienceLevel = 'NEW' | 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
export type Intensity = 'GENTLE' | 'MODERATE' | 'STRONG';

/** The signed-in student's own health profile (GET/PUT /me/health-profile). */
export interface HealthProfile {
  exists: boolean;
  dob: string | null;
  age: number | null;
  gender: Gender | null;
  heightCm: number | null;
  weightKg: number | null;
  experienceLevel: ExperienceLevel | null;
  preferredIntensity: Intensity | null;
  goals: string[];
  conditions: string[];
  painAreas: string[];
  injuryDetails: string | null;
  recentSurgery: boolean;
  surgeryDetails: string | null;
  isPregnant: boolean;
  pregnancyWeek: number | null;
  postpartum: boolean;
  medications: string | null;
  allergies: string | null;
  doctorClearance: boolean | null;
  /** Derived by the server: what video warnings and the AI filter read. */
  hasInjuries: boolean;
  hasHeartOrBp: boolean;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  emergencyContactRelation: string | null;
  medicalNotes: string | null;
  updatedAt: string | null;
}

export type SaveHealthProfileReq = Omit<HealthProfile, 'exists' | 'age' | 'hasInjuries' | 'hasHeartOrBp' | 'updatedAt'>;

export const HEALTH_GOALS: { code: string; label: string }[] = [
  { code: 'FLEXIBILITY', label: 'Dẻo dai hơn' }, { code: 'STRENGTH', label: 'Tăng sức mạnh' },
  { code: 'STRESS', label: 'Giảm căng thẳng' }, { code: 'BACK_PAIN', label: 'Giảm đau lưng' },
  { code: 'POSTURE', label: 'Cải thiện tư thế' }, { code: 'WEIGHT', label: 'Kiểm soát cân nặng' },
  { code: 'BREATHING', label: 'Hít thở tốt hơn' }, { code: 'SLEEP', label: 'Ngủ ngon hơn' },
  { code: 'REHAB', label: 'Phục hồi sau chấn thương' }, { code: 'PRENATAL', label: 'Yoga bầu' }
];

export const HEALTH_CONDITIONS: { code: string; label: string }[] = [
  { code: 'HIGH_BP', label: 'Huyết áp cao' }, { code: 'LOW_BP', label: 'Huyết áp thấp' }, { code: 'HEART', label: 'Bệnh tim' },
  { code: 'DIABETES', label: 'Tiểu đường' }, { code: 'ASTHMA', label: 'Hen suyễn' }, { code: 'OSTEOPOROSIS', label: 'Loãng xương' },
  { code: 'HERNIATED_DISC', label: 'Thoát vị đĩa đệm' }, { code: 'SCOLIOSIS', label: 'Cong vẹo cột sống' },
  { code: 'ARTHRITIS', label: 'Viêm khớp' }, { code: 'EPILEPSY', label: 'Động kinh' },
  { code: 'VERTIGO', label: 'Chóng mặt, rối loạn tiền đình' }, { code: 'GLAUCOMA', label: 'Tăng nhãn áp' }
];

export const PAIN_AREAS: { code: string; label: string }[] = [
  { code: 'NECK', label: 'Cổ' }, { code: 'SHOULDER', label: 'Vai' }, { code: 'UPPER_BACK', label: 'Lưng trên' },
  { code: 'LOWER_BACK', label: 'Thắt lưng' }, { code: 'HIP', label: 'Hông' }, { code: 'KNEE', label: 'Gối' },
  { code: 'WRIST', label: 'Cổ tay' }, { code: 'ANKLE', label: 'Cổ chân' }, { code: 'OTHER', label: 'Chỗ khác' }
];

@Injectable({ providedIn: 'root' })
export class HealthProfileApi {
  private readonly api = inject(ApiClient);

  mine(): Observable<HealthProfile> {
    return this.api.get<HealthProfile>('/me/health-profile');
  }

  save(req: SaveHealthProfileReq): Observable<HealthProfile> {
    return this.api.put<HealthProfile>('/me/health-profile', req);
  }
}
