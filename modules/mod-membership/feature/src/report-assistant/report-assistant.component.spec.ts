import { TestBed } from '@angular/core/testing';
import { provideExperimentalZonelessChangeDetection } from '@angular/core';
import { provideRouter, Router } from '@angular/router';
import { AuthService } from '@yoga/platform/auth';
import { of, throwError } from 'rxjs';
import { ReportAssistantApi } from '@yoga/mod-membership/data-access';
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

describe('ReportAssistantComponent', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;

  function setup(enabled = true, conversations: unknown[] = [], student = false) {
    api = {
      status: vi.fn().mockReturnValue(of({ videoTagging: false, managerChat: enabled && !student, studentChat: enabled && student })),
      conversations: vi.fn().mockReturnValue(of(conversations)),
      messages: vi.fn().mockReturnValue(of([
        { role: 'USER', text: 'Doanh thu?', toolsUsed: [], createdAt: '2026-11-26T01:00:00Z' },
        { role: 'MODEL', text: 'Doanh thu là **1.000.000 đ**.', toolsUsed: ['get_revenue_report'], createdAt: '2026-11-26T01:00:05Z' }
      ])),
      create: vi.fn().mockReturnValue(of({ id: 'c-new', title: 'Hội thoại mới', createdAt: '', lastMessageAt: '' })),
      ask: vi.fn().mockReturnValue(of({
        conversationId: 'c-new', title: 'Doanh thu tháng này?',
        message: { role: 'MODEL', text: 'Tháng này: **5.000.000 đ**', toolsUsed: ['list_branches', 'get_revenue_report'], createdAt: '' }
      })),
      delete: vi.fn().mockReturnValue(of(undefined))
    };
    TestBed.configureTestingModule({
      imports: [ReportAssistantComponent],
      providers: [
        provideExperimentalZonelessChangeDetection(),
        provideRouter([]),
        { provide: AuthService, useValue: { isStudent: () => student } },
        { provide: ReportAssistantApi, useValue: api },
        { provide: ZenConfirmService, useValue: { confirmDelete: vi.fn().mockResolvedValue(true) } }
      ]
    });
    const fixture = TestBed.createComponent(ReportAssistantComponent);
    fixture.detectChanges();
    return { fixture, page: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  }

  it('explains when the assistant is off and calls nothing else', () => {
    const { el } = setup(false);
    expect(el.textContent).toContain('Trợ lý số liệu chưa được bật');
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

  it('creates a conversation on the first question and shows the answer', async () => {
    const { fixture, page, el } = setup();
    page.draft.set('  Doanh thu tháng này?  ');
    await page.send();
    fixture.detectChanges();
    expect(api['create']).toHaveBeenCalledTimes(1);
    expect(api['ask']).toHaveBeenCalledWith('c-new', 'Doanh thu tháng này?');
    expect(page.messages().map(m => m.role)).toEqual(['USER', 'MODEL']);
    expect(page.conversations()[0]).toMatchObject({ id: 'c-new', title: 'Doanh thu tháng này?' });
    expect(el.textContent).toContain('Đã tra: Chi nhánh, Doanh thu');
    expect(page.asking()).toBe(false);
  });

  it('puts a failed question back in the box with the server message', async () => {
    const { page } = setup();
    api['ask'].mockReturnValue(throwError(() => ({ error: { code: 'AI_429_QUOTA', message: 'Bạn đã dùng hết lượt AI hôm nay.' } })));
    page.draft.set('Doanh thu?');
    await page.send();
    expect(page.messages()).toEqual([]);
    expect(page.draft()).toBe('Doanh thu?');
    expect(page.error()).toBe('Bạn đã dùng hết lượt AI hôm nay.');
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
    const { fixture, page, el } = setup(true, [], true);
    expect(el.textContent).toContain('Trợ lý An Yên');
    expect(page.samples()[0]).toContain('Tối nay');
    api['ask'].mockReturnValue(of({
      conversationId: 'c-new', title: 'Lớp Hatha tối nay',
      message: { role: 'MODEL', text: 'Có lớp **Hatha** 18:00. Bạn bấm Đặt chỗ bên dưới nhé.', toolsUsed: ['search_classes', 'propose_booking'],
        actions: [{ type: 'BOOK_CLASS', scheduleId: 'sch-1', label: 'Hatha – thứ Năm 18:00 – Cầu Giấy' }], createdAt: '' }
    }));
    page.draft.set('Đặt lớp Hatha tối nay');
    await page.send();
    fixture.detectChanges();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const button = el.querySelector<HTMLButtonElement>('[data-action="book"]')!;
    expect(button.textContent).toContain('Hatha – thứ Năm 18:00 – Cầu Giấy');
    button.click();
    expect(navigate).toHaveBeenCalledWith(['/schedule/calendar'], { queryParams: { book: 'sch-1' } });
    expect(el.textContent).toContain('Đã tra: Lịch lớp, Kiểm tra chỗ trống');
  });

  it('shows the student off-state when only the manager assistant is on', () => {
    api = undefined as never;
    const { el } = setup(false, [], true);
    expect(el.textContent).toContain('Trợ lý chưa được bật');
  });
});
