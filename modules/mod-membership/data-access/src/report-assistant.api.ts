import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpDownloadProgressEvent, HttpEventType } from '@angular/common/http';
import { API_BASE_URL, ApiClient } from '@yoga/platform/api';
import { Observable } from 'rxjs';

/** Which AI features the backend has turned on (GET /ai/status). */
export interface AiFeatureStatus {
  videoTagging: boolean;
  managerChat: boolean;
  studentChat: boolean;
  staffChat: boolean;
}

/** A button the assistant offers under an answer; it never acts by itself. */
export interface AssistantAction {
  type: 'BOOK_CLASS';
  scheduleId: string;
  label: string;
}

export interface AssistantConversation {
  id: string;
  title: string;
  createdAt: string;
  lastMessageAt: string;
}

export interface AssistantMessage {
  role: 'USER' | 'MODEL';
  text: string;
  /** Report functions the assistant called to answer (model messages only). */
  toolsUsed: string[];
  /** Buttons offered with a model message (e.g. open the booking dialog for a class). */
  actions?: AssistantAction[];
  createdAt: string;
}

export interface AssistantAnswer {
  conversationId: string;
  title: string;
  message: AssistantMessage;
}

/** Events of a streamed answer (POST .../messages/stream, Server-Sent Events). */
export type AssistantStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'reset' }
  | { type: 'tool'; name: string }
  | { type: 'done'; answer: AssistantAnswer }
  | { type: 'error'; code: string; message: string };

export interface HealthConsent {
  consented: boolean;
  updatedAt: string | null;
}

/** Parses complete SSE blocks ("event: x\ndata: {...}") into events; unknown events are skipped. */
export function parseSseBlock(block: string): AssistantStreamEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const raw of block.replace(/\r/g, '').split('\n')) {
    if (raw.startsWith('event:')) event = raw.slice(6).trim();
    else if (raw.startsWith('data:')) data.push(raw.slice(5).replace(/^ /, ''));
  }
  if (!data.length) return event === 'reset' ? { type: 'reset' } : null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data.join('\n'));
  } catch {
    return null;
  }
  switch (event) {
    case 'delta': return { type: 'delta', text: String(payload['text'] ?? '') };
    case 'reset': return { type: 'reset' };
    case 'tool': return { type: 'tool', name: String(payload['name'] ?? '') };
    case 'done': return { type: 'done', answer: payload as unknown as AssistantAnswer };
    case 'error': return { type: 'error', code: String(payload['code'] ?? ''), message: String(payload['message'] ?? '') };
    default: return null;
  }
}

/** Assistant conversations; the backend picks the assistant from the caller's role (manager, student, staff). */
@Injectable({ providedIn: 'root' })
export class ReportAssistantApi {
  private readonly api = inject(ApiClient);
  private readonly http = inject(HttpClient);
  private readonly baseUrl = inject(API_BASE_URL);

  status(): Observable<AiFeatureStatus> {
    return this.api.get<AiFeatureStatus>('/ai/status');
  }

  conversations(): Observable<AssistantConversation[]> {
    return this.api.get<AssistantConversation[]>('/ai/conversations');
  }

  create(): Observable<AssistantConversation> {
    return this.api.post<AssistantConversation>('/ai/conversations', {});
  }

  messages(conversationId: string): Observable<AssistantMessage[]> {
    return this.api.get<AssistantMessage[]>(`/ai/conversations/${conversationId}/messages`);
  }

  ask(conversationId: string, text: string): Observable<AssistantAnswer> {
    return this.api.post<AssistantAnswer>(`/ai/conversations/${conversationId}/messages`, { text });
  }

  /**
   * Streams the answer. Goes through HttpClient (so the auth interceptor adds the token) and reads the partial
   * response text as it arrives.
   */
  askStream(conversationId: string, text: string): Observable<AssistantStreamEvent> {
    return new Observable<AssistantStreamEvent>(subscriber => {
      let seen = 0;
      let buffer = '';
      const feed = (chunk: string, flush = false) => {
        buffer += chunk;
        let index: number;
        while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, '');
          const event = parseSseBlock(block);
          if (event) subscriber.next(event);
        }
        if (flush && buffer.trim()) {
          const event = parseSseBlock(buffer);
          buffer = '';
          if (event) subscriber.next(event);
        }
      };
      const sub = this.http.post(`${this.baseUrl}/ai/conversations/${conversationId}/messages/stream`, { text }, {
        observe: 'events', reportProgress: true, responseType: 'text', headers: { Accept: 'text/event-stream' }
      }).subscribe({
        next: event => {
          if (event.type === HttpEventType.DownloadProgress) {
            const partial = (event as HttpDownloadProgressEvent).partialText ?? '';
            feed(partial.slice(seen));
            seen = partial.length;
          } else if (event.type === HttpEventType.Response) {
            const body = typeof event.body === 'string' ? event.body : '';
            feed(body.slice(seen), true);
            seen = body.length;
            subscriber.complete();
          }
        },
        error: err => subscriber.error(err)
      });
      return () => sub.unsubscribe();
    });
  }

  delete(conversationId: string): Observable<void> {
    return this.api.delete<void>(`/ai/conversations/${conversationId}`);
  }

  healthConsent(): Observable<HealthConsent> {
    return this.api.get<HealthConsent>('/ai/health-consent');
  }

  setHealthConsent(consented: boolean): Observable<HealthConsent> {
    return this.api.put<HealthConsent>('/ai/health-consent', { consented });
  }
}
