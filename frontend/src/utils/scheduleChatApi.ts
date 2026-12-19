import api from './axios';

export type ScheduleChatJobRef = { jobId: string; label: string };

export type ScheduleChatDraft = {
  id?: string;
  jobId: string | null;
  label: string;
  body: string;
  phoneLast4?: string | null;
  hasPhone?: boolean;
};

export type ScheduleChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  jobs?: ScheduleChatJobRef[];
  drafts?: ScheduleChatDraft[];
  createdAt?: string;
};

export type ScheduleChatSummary = {
  id: string;
  title: string;
  projectId: string | null;
  createdAt?: string;
  updatedAt?: string;
};

export type ScheduleChat = ScheduleChatSummary & { messages: ScheduleChatMessage[] };

export type ScheduleChatProject = {
  id: string;
  name: string;
  instructions: string;
  createdAt?: string;
  updatedAt?: string;
};

export function chatSummaryOf(chat: ScheduleChatSummary): ScheduleChatSummary {
  return {
    id: chat.id,
    title: chat.title,
    projectId: chat.projectId,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  };
}

export async function fetchScheduleChats() {
  const { data } = await api.get<{ projects: ScheduleChatProject[]; chats: ScheduleChatSummary[] }>('/schedule-chat');
  return { projects: data?.projects || [], chats: data?.chats || [] };
}

export async function fetchScheduleChat(id: string) {
  const { data } = await api.get<{ chat: ScheduleChat }>(`/schedule-chat/chats/${id}`);
  return data.chat;
}

export async function startScheduleChat(message: string, projectId?: string | null) {
  const { data } = await api.post<{ chat: ScheduleChat }>('/schedule-chat/chats', { message, projectId: projectId || null });
  return data.chat;
}

export async function sendScheduleChatMessage(id: string, message: string) {
  const { data } = await api.post<{ chat: ScheduleChat }>(`/schedule-chat/chats/${id}/messages`, { message });
  return data.chat;
}

export async function updateScheduleChat(id: string, patch: { title?: string; projectId?: string | null }) {
  const { data } = await api.patch<{ chat: ScheduleChatSummary }>(`/schedule-chat/chats/${id}`, patch);
  return data.chat;
}

export async function deleteScheduleChat(id: string) {
  await api.delete(`/schedule-chat/chats/${id}`);
}

export async function createScheduleProject(name: string, instructions = '') {
  const { data } = await api.post<{ project: ScheduleChatProject }>('/schedule-chat/projects', { name, instructions });
  return data.project;
}

export async function updateScheduleProject(id: string, patch: { name?: string; instructions?: string }) {
  const { data } = await api.patch<{ project: ScheduleChatProject }>(`/schedule-chat/projects/${id}`, patch);
  return data.project;
}

export async function deleteScheduleProject(id: string) {
  await api.delete(`/schedule-chat/projects/${id}`);
}

export async function sendScheduleCustomerText(jobId: string, message: string) {
  const { data } = await api.post<{
    ok: boolean;
    sid?: string;
    to?: string;
    label?: string;
    phoneLast4?: string | null;
  }>('/schedule-chat/send-customer-text', { jobId, message });
  return data;
}

export function scheduleChatError(error: unknown, fallback: string) {
  const err = error as { response?: { status?: number; data?: { error?: string } }; message?: string };
  if (err?.response?.status === 503) return 'The assistant is not set up on the server yet.';
  return err?.response?.data?.error || err?.message || fallback;
}
