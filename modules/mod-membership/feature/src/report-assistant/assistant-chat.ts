import { AssistantAction, AssistantAnswer, AssistantMessage, ReportAssistantApi } from '@yoga/mod-membership/data-access';
import { AnswerBlock, formatAnswer } from './assistant-format';

/** A message as the chat views render it (shared by the full page and the floating widget). */
export interface ViewMessage extends AssistantMessage {
  blocks: AnswerBlock[];
  actions: AssistantAction[];
  /** The answer being streamed right now. */
  streaming?: boolean;
  /** Function the assistant is calling while streaming (shown as "Đang tra ..."). */
  tool?: string | null;
}

export function toView(m: AssistantMessage): ViewMessage {
  return {
    ...m,
    toolsUsed: m.toolsUsed ?? [],
    actions: (m.actions ?? []).filter(a => a?.type === 'BOOK_CLASS' && !!a.scheduleId),
    blocks: m.role === 'MODEL' ? formatAnswer(m.text) : []
  };
}

export function streamingView(text: string, tool: string | null): ViewMessage {
  return { role: 'MODEL', text, toolsUsed: [], actions: [], createdAt: '', blocks: formatAnswer(text), streaming: true, tool };
}

export function errorMessage(err: unknown, fallback: string): string {
  const body = (err as { error?: { message?: unknown } } | null)?.error;
  return body && typeof body.message === 'string' && body.message ? body.message : fallback;
}

/**
 * Asks with a streamed answer: {@code progress} gets the text so far and the function being called; resolves with
 * the stored answer, or rejects with {error: {code, message}} like an HTTP error so callers handle both the same way.
 */
export function streamAnswer(api: ReportAssistantApi, conversationId: string, text: string,
                             progress: (text: string, tool: string | null) => void): Promise<AssistantAnswer> {
  return new Promise<AssistantAnswer>((resolve, reject) => {
    let shown = '';
    let tool: string | null = null;
    let finished = false;
    api.askStream(conversationId, text).subscribe({
      next: event => {
        switch (event.type) {
          case 'delta':
            shown += event.text;
            tool = null;
            progress(shown, tool);
            break;
          case 'reset':
            shown = '';
            progress(shown, tool);
            break;
          case 'tool':
            tool = event.name;
            progress(shown, tool);
            break;
          case 'done':
            finished = true;
            resolve(event.answer);
            break;
          case 'error':
            finished = true;
            reject({ error: { code: event.code, message: event.message } });
            break;
        }
      },
      error: err => {
        if (!finished) reject(err);
      },
      complete: () => {
        if (!finished) reject({ error: { message: 'Kết nối bị ngắt trước khi trợ lý trả lời xong. Vui lòng thử lại.' } });
      }
    });
  });
}
