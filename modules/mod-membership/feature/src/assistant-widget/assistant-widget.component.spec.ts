import { TestBed } from '@angular/core/testing';
import { provideExperimentalZonelessChangeDetection } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { AssistantStreamEvent, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { AuthService } from '@yoga/platform/auth';
import { ZenConfirmService } from '@yoga/platform/ui';
import { AssistantWidgetComponent } from './assistant-widget.component';

describe('AssistantWidgetComponent', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;

  function setup(studentChat = true, conversations: unknown[] = [], role: 'student' | 'receptionist' | 'instructor' | 'manager' = 'student',
    staffChat = false, managerChat = false) {
    api = {
      status: vi.fn().mockReturnValue(of({ videoTagging: false, managerChat, studentChat, staffChat })),
      conversations: vi.fn().mockReturnValue(of(conversations)),
      messages: vi.fn().mockReturnValue(of([
        { role: 'USER', text: 'Thẻ còn mấy buổi?', toolsUsed: [], createdAt: '' },
        { role: 'MODEL', text: 'Thẻ của bạn còn **4 buổi**.', toolsUsed: ['get_my_passes'], createdAt: '' }
      ])),
      create: vi.fn().mockReturnValue(of({ id: 'c-new', title: 'Hội thoại mới', createdAt: '', lastMessageAt: '' })),
      askStream: vi.fn().mockReturnValue(of<AssistantStreamEvent>({ type: 'delta', text: 'Có lớp ' }, {
        type: 'done', answer: {
          conversationId: 'c-new', title: 'Lớp tối nay',
          message: { role: 'MODEL', text: 'Có lớp **Hatha** 18:00.', toolsUsed: ['search_classes', 'propose_booking'],
            actions: [{ type: 'BOOK_CLASS', scheduleId: 'sch-1', label: 'Hatha – 18:00 – Cầu Giấy' }], createdAt: '' }
        }
      })),
      delete: vi.fn(),
      healthConsent: vi.fn().mockReturnValue(of({ consented: true, updatedAt: '' })),
      setHealthConsent: vi.fn((on: boolean) => of({ consented: on, updatedAt: '' }))
    };
    TestBed.configureTestingModule({
      imports: [AssistantWidgetComponent],
      providers: [provideExperimentalZonelessChangeDetection(), provideRouter([]), { provide: ReportAssistantApi, useValue: api },
        { provide: AuthService, useValue: { isStudent: () => role === 'student', isReceptionist: () => role === 'receptionist', isInstructor: () => role === 'instructor' } },
        { provide: ZenConfirmService, useValue: { confirm: vi.fn().mockResolvedValue(true) } }]
    });
    const fixture = TestBed.createComponent(AssistantWidgetComponent);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('shows nothing when the student assistant is off', () => {
    const { el } = setup(false);
    expect(el.querySelector('[data-testid="assistant-fab"]')).toBeNull();
  });

  it('opens a small chat from the floating button and reloads the latest conversation', async () => {
    const { fixture, el } = setup(true, [{ id: 'c1', title: 'Thẻ', createdAt: '', lastMessageAt: '' }]);
    expect(el.querySelector('[data-testid="assistant-panel"]')).toBeNull();
    el.querySelector<HTMLButtonElement>('[data-testid="assistant-fab"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="assistant-panel"]')).not.toBeNull();
    expect(api['messages']).toHaveBeenCalledWith('c1');
    expect(el.querySelector('[data-testid="answer"] strong')?.textContent).toBe('4 buổi');
  });

  it('asks, shows the booking button, and the button opens the calendar dialog', async () => {
    const { fixture, page, el } = setup();
    page.toggle();
    page.draft.set('Tối nay có lớp Hatha không?');
    await page.send();
    fixture.detectChanges();
    expect(api['create']).toHaveBeenCalled();
    expect(api['askStream']).toHaveBeenCalledWith('c-new', 'Tối nay có lớp Hatha không?');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    el.querySelector<HTMLButtonElement>('[data-action="book"]')!.click();
    expect(navigate).toHaveBeenCalledWith(['/schedule/calendar'], { queryParams: { book: 'sch-1' } });
    expect(page.open()).toBe(false);
  });

  it('keeps a failed question in the box and closes on Escape', async () => {
    const { page } = setup();
    api['askStream'].mockReturnValue(throwError(() => ({ error: { message: 'Bạn đã dùng hết lượt AI hôm nay.' } })));
    page.toggle();
    page.draft.set('Lịch của tôi?');
    await page.send();
    expect(page.messages()).toEqual([]);
    expect(page.draft()).toBe('Lịch của tôi?');
    expect(page.error()).toBe('Bạn đã dùng hết lượt AI hôm nay.');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(page.open()).toBe(false);
  });

  it('shows the health switch state and can turn it off without a prompt', async () => {
    const { fixture, page, el } = setup();
    page.toggle();
    fixture.detectChanges();
    expect(el.querySelector('.health')?.textContent).toContain('Bật');
    await page.toggleHealthConsent();
    expect(api['setHealthConsent']).toHaveBeenCalledWith(false);
    expect(page.healthConsent()).toBe(false);
  });

  it('shows the staff assistant for receptionists without the health switch', () => {
    const { fixture, page, el } = setup(false, [], 'receptionist', true);
    expect(el.querySelector('[data-testid="assistant-fab"]')).not.toBeNull();
    page.toggle();
    fixture.detectChanges();
    expect(el.querySelector('.panel__name')?.textContent).toContain('Trợ lý lễ tân');
    expect(el.querySelector('.health')).toBeNull();
    expect(api['healthConsent']).not.toHaveBeenCalled();
  });

  it('shows the data assistant for managers only when manager chat is on', () => {
    expect(setup(true, [], 'manager', true, false).el.querySelector('[data-testid="assistant-fab"]')).toBeNull();
    TestBed.resetTestingModule();
    const { el } = setup(false, [], 'manager', false, true);
    expect(el.querySelector('[data-testid="assistant-fab"]')).not.toBeNull();
  });
});
