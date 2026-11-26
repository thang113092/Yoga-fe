import { TestBed } from '@angular/core/testing';
import { provideExperimentalZonelessChangeDetection } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { AuthService } from '@yoga/platform/auth';
import { AssistantStreamEvent, parseSseBlock, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { ZenConfirmService } from '@yoga/platform/ui';
import { ReportAssistantComponent } from './report-assistant.component';
import { formatAnswer, splitBold } from './assistant-format';

describe('formatAnswer', () => {
  it('turns bullets and bold into blocks, never markup', () => {
    expect(formatAnswer('Doanh thu là **12.500.000 đ**.\n\n- Cầu Giấy: **8.000.000 đ**\n- Quận 1: 4.500.000 đ')).toEqual([
      { kind: 'p', runs: [{ text: 'Doanh thu là ', bold: false }, { text: '12.500.000 đ', bold: true }, { text: '.', bold: false }] },
      { kind: 'li', runs: [{ text: 'Cầu Giấy: ', bold: false }, { text: '8.000.000 đ', bold: true }] },
      { kind: 'li', runs: [{ text: 'Quận 1: 4.500.000 đ', bold: false }] }
    ]);
  });

  it('keeps unmatched stars and html as plain text', () => {
    expect(splitBold('2 ** 3')).toEqual([{ text: '2 ** 3', bold: false }]);
    expect(formatAnswer('<img src=x onerror=alert(1)>')[0].runs[0].text).toBe('<img src=x onerror=alert(1)>');
    expect(formatAnswer('## Tổng quan')[0].runs[0].text).toBe('Tổng quan');
  });
});

describe('parseSseBlock', () => {
  it('reads Spring SSE events', () => {
    expect(parseSseBlock('event:delta\ndata:{"text":"Xin "}')).toEqual({ type: 'delta', text: 'Xin ' });
    expect(parseSseBlock('event:tool\r\ndata:{"name":"search_classes"}')).toEqual({ type: 'tool', name: 'search_classes' });
    expect(parseSseBlock('event:reset\ndata:{}')).toEqual({ type: 'reset' });
    expect(parseSseBlock('event:error\ndata:{"code":"AI_429_QUOTA","message":"Hết lượt"}')).toEqual({ type: 'error', code: 'AI_429_QUOTA', message: 'Hết lượt' });
    expect(parseSseBlock('event:done\ndata:{"conversationId":"c1","title":"T","message":{"role":"MODEL","text":"ok"}}'))
      .toMatchObject({ type: 'done', answer: { conversationId: 'c1' } });
    expect(parseSseBlock(': keep-alive')).toBeNull();
    expect(parseSseBlock('event:delta\ndata:not json')).toBeNull();
  });
});

type Role = 'manager' | 'student' | 'receptionist' | 'instructor';

describe('ReportAssistantComponent', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let confirm: ReturnType<typeof vi.fn>;

  const done = (text: string, extra: Record<string, unknown> = {}): AssistantStreamEvent => ({
    type: 'done',
    answer: { conversationId: 'c-new', title: 'Doanh thu tháng này?', message: { role: 'MODEL', text, toolsUsed: ['get_revenue_report'], createdAt: '', ...extra } }
  });

  function setup(enabled = true, conversations: unknown[] = [], role: Role = 'manager') {
    confirm = vi.fn().mockResolvedValue(true);
    api = {
      status: vi.fn().mockReturnValue(of({
        videoTagging: false, managerChat: enabled && role === 'manager', studentChat: enabled && role === 'student',
        staffChat: enabled && (role === 'receptionist' || role === 'instructor')
      })),
      conversations: vi.fn().mockReturnValue(of(conversations)),
      messages: vi.fn().mockReturnValue(of([
        { role: 'USER', text: 'Doanh thu?', toolsUsed: [], createdAt: '2026-11-26T01:00:00Z' },
        { role: 'MODEL', text: 'Doanh thu là **1.000.000 đ**.', toolsUsed: ['get_revenue_report'], createdAt: '2026-11-26T01:00:05Z' }
      ])),
      create: vi.fn().mockReturnValue(of({ id: 'c-new', title: 'Hội thoại mới', createdAt: '', lastMessageAt: '' })),
      askStream: vi.fn().mockReturnValue(of<AssistantStreamEvent>(
        { type: 'tool', name: 'get_revenue_report' }, { type: 'delta', text: 'Tháng này: ' }, done('Tháng này: **5.000.000 đ**'))),
      delete: vi.fn().mockReturnValue(of(undefined)),
      healthConsent: vi.fn().mockReturnValue(of({ consented: false, updatedAt: null })),
      setHealthConsent: vi.fn((on: boolean) => of({ consented: on, updatedAt: '' }))
    };
    TestBed.configureTestingModule({
      imports: [ReportAssistantComponent],
      providers: [
        provideExperimentalZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: { isStudent: () => role === 'student', isReceptionist: () => role === 'receptionist', isInstructor: () => role === 'instructor' } },
        { provide: ReportAssistantApi, useValue: api },
        { provide: ZenConfirmService, useValue: { confirmDelete: vi.fn().mockResolvedValue(true), confirm } }
      ]
    });
    const fixture = TestBed.createComponent(ReportAssistantComponent);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('explains when the assistant is off and calls nothing else', () => {
    const { el } = setup(false);
    expect(el.textContent).toContain('Trợ lý chưa được bật');
    expect(api['conversations']).not.toHaveBeenCalled();
  });

  it('opens the latest conversation and renders bold answers with their sources', async () => {
    const { fixture, el } = setup(true, [{ id: 'c1', title: 'Doanh thu?', createdAt: '', lastMessageAt: '2026-11-26T01:00:05Z' }]);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api['messages']).toHaveBeenCalledWith('c1');
    const answer = el.querySelector('[data-testid="answer"]')!;
    expect(answer.querySelector('strong')?.textContent).toBe('1.000.000 đ');
    expect(answer.textContent).toContain('Đã tra: Doanh thu');
  });

  it('streams the answer: shows the tool being called, then the growing text, then the stored answer', async () => {
    const { fixture, page, el } = setup();
    const events = new Subject<AssistantStreamEvent>();
    api['askStream'].mockReturnValue(events);
    page.draft.set('  Doanh thu tháng này?  ');
    const sending = page.send();
    await Promise.resolve();
    await Promise.resolve();

    events.next({ type: 'tool', name: 'get_revenue_report' });
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="waiting"]')?.textContent).toContain('Đang tra: Doanh thu');

    events.next({ type: 'delta', text: 'Tháng này: ' });
    events.next({ type: 'delta', text: '**5 triệu**' });
    fixture.detectChanges();
    expect(page.messages().at(-1)).toMatchObject({ streaming: true, text: 'Tháng này: **5 triệu**' });
    expect(el.querySelector('[data-testid="answer"].is-streaming strong')?.textContent).toBe('5 triệu');

    events.next(done('Tháng này: **5.000.000 đ**'));
    await sending;
    fixture.detectChanges();
    expect(api['askStream']).toHaveBeenCalledWith('c-new', 'Doanh thu tháng này?');
    expect(page.messages().map(m => [m.role, !!m.streaming])).toEqual([['USER', false], ['MODEL', false]]);
    expect(page.conversations()[0]).toMatchObject({ id: 'c-new', title: 'Doanh thu tháng này?' });
    expect(page.asking()).toBe(false);
  });

  it('a reset drops the preamble shown before a lookup', async () => {
    const { page } = setup();
    const events = new Subject<AssistantStreamEvent>();
    api['askStream'].mockReturnValue(events);
    page.draft.set('Doanh thu?');
    const sending = page.send();
    await Promise.resolve();
    await Promise.resolve();
    events.next({ type: 'delta', text: 'Để mình tra...' });
    events.next({ type: 'reset' });
    expect(page.messages().at(-1)?.text).toBe('');
    events.next(done('Xong'));
    await sending;
  });

  it('puts a failed question back in the box with the server message', async () => {
    const { page } = setup();
    api['askStream'].mockReturnValue(of<AssistantStreamEvent>({ type: 'delta', text: 'Đang' },
      { type: 'error', code: 'AI_429_QUOTA', message: 'Bạn đã dùng hết lượt AI hôm nay.' }));
    page.draft.set('Doanh thu?');
    await page.send();
    expect(page.messages()).toEqual([]);
    expect(page.draft()).toBe('Doanh thu?');
    expect(page.error()).toBe('Bạn đã dùng hết lượt AI hôm nay.');

    api['askStream'].mockReturnValue(throwError(() => ({ error: { message: 'Mất kết nối' } })));
    await page.send();
    expect(page.error()).toBe('Mất kết nối');
  });

  it('sends on Enter but not on Shift+Enter', () => {
    const { page } = setup();
    const send = vi.spyOn(page, 'send').mockResolvedValue();
    page.onKeydown(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true }));
    expect(send).not.toHaveBeenCalled();
    page.onKeydown(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('deletes a conversation and clears it when open', async () => {
    const { fixture, page } = setup(true, [{ id: 'c1', title: 'Doanh thu?', createdAt: '', lastMessageAt: '' }]);
    await fixture.whenStable();
    await page.remove(page.conversations()[0]);
    expect(api['delete']).toHaveBeenCalledWith('c1');
    expect(page.conversations()).toEqual([]);
    expect(page.activeId()).toBeNull();
  });

  it('gives students their own assistant and a booking button that opens the calendar', async () => {
    const { fixture, page, el } = setup(true, [], 'student');
    expect(el.textContent).toContain('Trợ lý An Yên');
    api['askStream'].mockReturnValue(of<AssistantStreamEvent>(done('Có lớp **Hatha** 18:00.', {
      toolsUsed: ['search_classes', 'propose_booking'], actions: [{ type: 'BOOK_CLASS', scheduleId: 'sch-1', label: 'Hatha – 18:00 – Cầu Giấy' }]
    })));
    page.draft.set('Đặt lớp Hatha tối nay');
    await page.send();
    fixture.detectChanges();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    el.querySelector<HTMLButtonElement>('[data-action="book"]')!.click();
    expect(navigate).toHaveBeenCalledWith(['/schedule/calendar'], { queryParams: { book: 'sch-1' } });
    expect(el.textContent).toContain('Đã tra: Lịch lớp, Kiểm tra chỗ trống');
  });

  it('health suggestions need an explicit yes and can be turned off', async () => {
    const { fixture, page, el } = setup(true, [], 'student');
    expect(el.textContent).toContain('Gợi ý theo sức khỏe');
    confirm.mockResolvedValueOnce(false);
    await page.toggleHealthConsent();
    expect(api['setHealthConsent']).not.toHaveBeenCalled();

    await page.toggleHealthConsent();
    expect(confirm.mock.calls.at(-1)![0].message).toContain('3 mục có/không');
    expect(api['setHealthConsent']).toHaveBeenLastCalledWith(true);
    expect(page.healthConsent()).toBe(true);

    await page.toggleHealthConsent();
    expect(api['setHealthConsent']).toHaveBeenLastCalledWith(false);
    expect(confirm).toHaveBeenCalledTimes(2);
    fixture.detectChanges();
    expect(page.healthConsent()).toBe(false);
  });

  it('managers do not see the health switch', () => {
    const { el } = setup();
    expect(el.querySelector('[data-action="health"]')).toBeNull();
    expect(api['healthConsent']).not.toHaveBeenCalled();
  });

  it('receptionists and instructors get the staff assistant with their own questions', () => {
    const r = setup(true, [], 'receptionist');
    expect(r.el.textContent).toContain('Trợ lý lễ tân');
    expect(r.page.samples()[1]).toContain('Lớp 18:00');
    TestBed.resetTestingModule();
    const i = setup(true, [], 'instructor');
    expect(i.el.textContent).toContain('Trợ lý huấn luyện viên');
    expect(i.page.samples()[0]).toContain('Tuần này tôi dạy');
    TestBed.resetTestingModule();
    expect(setup(false, [], 'instructor').el.textContent).toContain('Trợ lý chưa được bật');
  });
});
