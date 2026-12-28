import axios from 'axios';

import type { MailDetail, MailFolder, MailSummary, MailSummaryState, SendMailInput } from './types';

export interface MailPage {
  messages: MailSummary[];
  nextCursor: string | null;
}

export const mailApi = {
  async summary(): Promise<MailSummaryState> {
    const { data } = await axios.get<MailSummaryState>('/api/mail/summary');
    return {
      enabled: data.enabled,
      suspended: Boolean(data.suspended),
      address: data.address ?? null,
      mailboxes: data.mailboxes ?? (data.address ? [data.address] : []),
      unread: data.unread ?? 0,
    };
  },

  async list(folder: MailFolder, cursor?: string | null, email?: string): Promise<MailPage> {
    const { data } = await axios.get<MailPage>('/api/mail', {
      params: { folder, ...(cursor && { cursor }), ...(email && { email }) },
    });
    return data;
  },

  async get(id: string, email?: string): Promise<MailDetail> {
    const { data } = await axios.get<{ message: MailDetail }>(`/api/mail/${id}`, {
      params: email ? { email } : undefined,
    });
    return data.message;
  },

  async setRead(id: string, read: boolean, email?: string): Promise<void> {
    await axios.patch(`/api/mail/${id}`, { read, email });
  },

  async remove(id: string, email?: string): Promise<void> {
    await axios.delete(`/api/mail/${id}`, { data: { email } });
  },

  async send(input: SendMailInput, email?: string): Promise<MailDetail> {
    const { data } = await axios.post<{ message: MailDetail }>('/api/mail/send', {
      ...input,
      email,
    });
    return data.message;
  },
};

export function attachmentUrl(messageId: string, attachmentId: string): string {
  return `/api/mail/${messageId}/attachments/${attachmentId}`;
}
