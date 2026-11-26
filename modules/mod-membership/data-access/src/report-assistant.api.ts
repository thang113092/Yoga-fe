import { inject, Injectable } from '@angular/core';
import { ApiClient } from '@yoga/platform/api';
import { Observable } from 'rxjs';

/** Which AI features the backend has turned on (GET /ai/status). */
export interface AiFeatureStatus {
  videoTagging: boolean;
  managerChat: boolean;
  studentChat: boolean;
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

/** Assistant conversations: report assistant for managers, student assistant for students (the backend picks by role). */
@Injectable({ providedIn: 'root' })
export class ReportAssistantApi {
  private readonly api = inject(ApiClient);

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

  delete(conversationId: string): Observable<void> {
    return this.api.delete<void>(`/ai/conversations/${conversationId}`);
  }
}
