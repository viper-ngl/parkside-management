import EmailShell, { EmailShellProps, baseUrl } from '@/emails/shell';
import prisma from '@/utils/database';
import { POSTBOUND_API_URL } from '@/utils/postbound';
import axios from 'axios';
import nodemailer, { type Transporter } from 'nodemailer';
import { render } from 'react-email';

export interface SendEmailOptions extends EmailShellProps {
  to: string | string[];
  subject: string;
  replyTo?: string | string[];
  tags?: { name: string; value: string }[];
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export type EmailProviderKind = 'resend' | 'postbound' | 'smtp' | 'console';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string | null;
}

export interface EmailConfig {
  provider: EmailProviderKind;
  /** Envelope sender. Required for real delivery. */
  from: string | null;
  postboundKey: string | null;
  resendApiKey: string | null;
  smtp: SmtpConfig | null;
  /** Where the configuration came from, so the UI can lock env-managed settings. */
  source: 'env' | 'instance' | 'none';
}

export interface OutgoingMessage {
  from: string;
  to: string | string[];
  cc?: string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string | string[];
  tags?: { name: string; value: string }[];
  headers: Record<string, string>;
}

export const EMAIL_CONFIG_KEYS = [
  'emailProvider',
  'emailFrom',
  'emailPbApiKey',
  'emailResendApiKey',
  'emailSmtpHost',
  'emailSmtpPort',
  'emailSmtpSecure',
  'emailSmtpUser',
  'emailSmtpPass',
  'emailUserDomain',
  'emailPbWebhookSecret',
] as const;

const CONFIG_CACHE_TTL_MS = 30_000;

let configCache: { value: EmailConfig; expiresAt: number } | null = null;

/** Drops the cached provider config, e.g. right after the instance settings are saved. */
export function invalidateEmailConfigCache(): void {
  configCache = null;
  transporter = null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function parsePort(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed < 65536 ? parsed : fallback;
}

function buildConfig(
  provider: EmailProviderKind,
  from: string | null,
  postboundKey: string | null,
  resendApiKey: string | null,
  smtp: SmtpConfig | null,
  source: EmailConfig['source'],
): EmailConfig {
  return { provider, from, postboundKey, resendApiKey, smtp, source };
}

function fromEnv(): EmailConfig | null {
  const forced = process.env.EMAIL_PROVIDER;
  const resendKey = asString(process.env.RESEND_API_KEY);
  const pbKey = asString(process.env.PB_API_KEY);
  const smtpHost = asString(process.env.SMTP_HOST);

  const provider: EmailProviderKind | null =
    forced === 'resend' || forced === 'postbound' || forced === 'smtp'
      ? forced
      : resendKey
        ? 'resend'
        : pbKey
          ? 'postbound'
          : smtpHost
            ? 'smtp'
            : null;

  if (!provider) return null;

  const from =
    asString(process.env.RESEND_FROM) ??
    asString(process.env.PB_FROM) ??
    asString(process.env.SMTP_FROM);

  if (provider === 'resend') {
    return buildConfig('resend', from, null, resendKey, null, 'env');
  }

  if (provider === 'postbound') {
    return buildConfig('postbound', from, pbKey, null, null, 'env');
  }

  if (!smtpHost) return null;

  const port = parsePort(process.env.SMTP_PORT, 587);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

  return buildConfig(
    'smtp',
    from,
    null,
    null,
    {
      host: smtpHost,
      port,
      secure,
      user: asString(process.env.SMTP_USER),
      pass: asString(process.env.SMTP_PASS),
      from: asString(process.env.SMTP_FROM),
    },
    'env',
  );
}

async function fromInstanceConfig(
  preloadedRows?: { key: string; value: unknown }[],
): Promise<EmailConfig | null> {
  const rows =
    preloadedRows ??
    (await prisma.instanceConfig.findMany({
      where: { key: { in: [...EMAIL_CONFIG_KEYS] } },
    }));

  const map = rows.reduce<Record<string, unknown>>((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});

  const forced = asString(map.emailProvider);
  const pbKey = asString(map.emailPbApiKey);
  const resendKey = asString(map.emailResendApiKey);
  const smtpHost = asString(map.emailSmtpHost);
  const from = asString(map.emailFrom);

  if (typeof map.emailProvider === 'string') {
    if (forced === 'resend') {
      return buildConfig('resend', from, null, resendKey, null, 'instance');
    }

    if (forced === 'postbound') {
      return buildConfig('postbound', from, pbKey, null, null, 'instance');
    }

    if (forced === 'smtp') {
      const port = parsePort(map.emailSmtpPort, 587);
      const secure = typeof map.emailSmtpSecure === 'boolean' ? map.emailSmtpSecure : port === 465;

      return buildConfig(
        'smtp',
        from,
        null,
        null,
        {
          host: smtpHost ?? '',
          port,
          secure,
          user: asString(map.emailSmtpUser),
          pass: asString(map.emailSmtpPass),
          from,
        },
        'instance',
      );
    }

    return buildConfig('console', null, null, null, null, 'instance');
  }

  const provider: EmailProviderKind | null = resendKey
    ? 'resend'
    : pbKey
      ? 'postbound'
      : smtpHost
        ? 'smtp'
        : null;

  if (!provider) return null;

  if (provider === 'resend') {
    return buildConfig('resend', from, null, resendKey, null, 'instance');
  }

  if (provider === 'postbound') {
    return buildConfig('postbound', from, pbKey, null, null, 'instance');
  }

  if (!smtpHost) return null;

  const port = parsePort(map.emailSmtpPort, 587);
  const secure = typeof map.emailSmtpSecure === 'boolean' ? map.emailSmtpSecure : port === 465;

  return buildConfig(
    'smtp',
    from,
    null,
    null,
    {
      host: smtpHost,
      port,
      secure,
      user: asString(map.emailSmtpUser),
      pass: asString(map.emailSmtpPass),
      from,
    },
    'instance',
  );
}

export async function getEmailConfig(
  preloadedRows?: { key: string; value: unknown }[],
): Promise<EmailConfig> {
  if (configCache && configCache.expiresAt > Date.now()) {
    return configCache.value;
  }

  const instanceConfig = await fromInstanceConfig(preloadedRows).catch(() => null);
  const config =
    instanceConfig ?? fromEnv() ?? buildConfig('console', null, null, null, null, 'none');

  configCache = { value: config, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };

  return config;
}

export function isEmailConfigured(config: EmailConfig): boolean {
  if (config.provider === 'resend') return Boolean(config.resendApiKey && config.from);
  if (config.provider === 'postbound') return Boolean(config.postboundKey && config.from);
  if (config.provider === 'smtp') return Boolean(config.smtp?.host && config.from);
  return false;
}

export async function sendViaPostbound(msg: OutgoingMessage, apiKey: string): Promise<string> {
  try {
    const { data } = await axios.post<{ id: string }>(
      `${POSTBOUND_API_URL}/emails`,
      {
        from: msg.from,
        to: msg.to,
        cc: msg.cc,
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        reply_to: msg.replyTo,
        tags: msg.tags,
        headers: msg.headers,
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
        },
        timeout: 15_000,
      },
    );
    return data.id;
  } catch (err) {
    if (axios.isAxiosError(err)) {
      throw new Error(
        `Postbound ${err.response?.status ?? 'network error'}: ${
          err.response ? JSON.stringify(err.response.data) : err.message
        }`,
      );
    }
    throw err;
  }
}

export async function sendViaResend(msg: OutgoingMessage, apiKey: string): Promise<string> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: msg.from,
      to: msg.to,
      cc: msg.cc,
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      reply_to: msg.replyTo,
      tags: msg.tags,
      headers: msg.headers,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await response.json().catch(() => ({}))) as {
    id?: string;
    message?: string;
    name?: string;
  };
  if (!response.ok) {
    throw new Error(
      `Resend ${response.status}: ${data.message ?? data.name ?? 'Email request failed'}`,
    );
  }
  if (!data.id) throw new Error('Resend did not return an email ID');
  return data.id;
}

let transporter: Transporter | null = null;
let transporterKey: string | null = null;

function getTransporter(smtp: SmtpConfig): Transporter {
  const key = `${smtp.host}:${smtp.port}:${smtp.secure}:${smtp.user ?? ''}:${smtp.pass ? '1' : '0'}`;

  if (!transporter || transporterKey !== key) {
    transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass ?? '' } : undefined,
    });
    transporterKey = key;
  }

  return transporter;
}

async function sendViaSmtp(msg: OutgoingMessage, smtp: SmtpConfig): Promise<string> {
  const info = await getTransporter(smtp).sendMail({
    from: smtp.from ?? msg.from,
    to: msg.to,
    cc: msg.cc,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    replyTo: msg.replyTo,
    headers: msg.headers,
  });
  return info.messageId;
}

export async function sendEmail(options: SendEmailOptions): Promise<string | null> {
  const {
    to,
    subject,
    replyTo,
    tags,
    headers,
    idempotencyKey: _idempotencyKey,
    ...shellProps
  } = options;

  const config = await getEmailConfig();
  const appUrl = baseUrl.replace(/\/$/, '');

  if (process.env.NODE_ENV === 'production' && !appUrl.startsWith('http')) {
    throw new Error('Set PUBLIC_URL (or NEXTAUTH_URL) for emails');
  }

  const element = <EmailShell {...shellProps} />;
  const html = await render(element);
  const text = await render(element, { plainText: true });

  const finalHeaders: Record<string, string> = {
    ...(appUrl.startsWith('http') && {
      'List-Unsubscribe': `<${appUrl}/settings?tab=email>`,
    }),
    ...headers,
  };

  if (config.provider === 'console') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'No email provider configured (set one in instance settings, or PB_API_KEY / SMTP_HOST)',
      );
    }

    console.log(`[email:dev] to=${[to].flat().join(',')} subject="${subject}"\n${text}`);
    return null;
  }

  if (!config.from) {
    throw new Error('No sender address configured (set PB_FROM or the instance email sender)');
  }

  const msg: OutgoingMessage = {
    from: config.from,
    to,
    subject,
    html,
    text,
    replyTo,
    tags,
    headers: finalHeaders,
  };

  if (config.provider === 'resend') {
    if (!config.resendApiKey) throw new Error('Resend API key is missing');
    return sendViaResend(msg, config.resendApiKey);
  }

  if (config.provider === 'postbound') {
    if (!config.postboundKey) throw new Error('Postbound API key is missing');
    return sendViaPostbound(msg, config.postboundKey);
  }

  if (!config.smtp) throw new Error('SMTP settings are missing');
  return sendViaSmtp(msg, config.smtp);
}
