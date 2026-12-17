import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import nodemailer from 'nodemailer';
import { createServer as createViteServer } from 'vite';
import { isTerminalConfigured, registerTerminalRoutes } from './server-terminal.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const CANONICAL_ORIGINS = ['https://1attend.max7.work'];

interface FirebaseClientConfig {
  apiKey?: string;
}

function loadFirebaseApiKey(): string {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as FirebaseClientConfig;
      return typeof parsed.apiKey === 'string' ? parsed.apiKey : '';
    }
  } catch {
    // Ignore read/parse errors
  }
  return '';
}

const FIREBASE_WEB_API_KEY = loadFirebaseApiKey();

function getAllowedOrigins(): Set<string> {
  const set = new Set<string>(CANONICAL_ORIGINS);
  set.add(`http://localhost:${PORT}`);
  set.add(`http://127.0.0.1:${PORT}`);

  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    try {
      set.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const extra = (process.env.ALLOWED_ORIGINS || '').split(',');
  for (const item of extra) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      set.add(new URL(trimmed).origin);
    } catch {
      // Ignore invalid origin entries
    }
  }
  return set;
}

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  if (getAllowedOrigins().has(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.hostname === '1attend.max7.work' && url.protocol === 'https:') {
      return true;
    }
    if (url.hostname.endsWith('.run.app') && url.protocol === 'https:') {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function stripHeaderBreaks(val: string, maxLen: number): string {
  return val.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(val: string): boolean {
  return (
    val.length >= 3 &&
    val.length <= 254 &&
    !/[\r\n]/.test(val) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)
  );
}

function isEmailProviderConfigured(): boolean {
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    return true;
  }
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim(),
  );
}

async function verifyFirebaseBearerToken(
  authHeader: string | undefined,
): Promise<{ uid: string; email: string } | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ') || !FIREBASE_WEB_API_KEY) {
    return null;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 8192) return null;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.localId || !user?.email || !user.emailVerified) {
      return null;
    }
    return { uid: user.localId, email: user.email.toLowerCase() };
  } catch {
    return null;
  }
}

function resolveSafeInviteUrl(req: Request, inviteId: string, inviteCode: string): string {
  const reqOrigin = req.header('Origin');
  const reqHost = req.get('host') || `localhost:${PORT}`;
  const fallbackOrigin =
    reqHost === '1attend.max7.work'
      ? 'https://1attend.max7.work'
      : `${req.protocol}://${reqHost}`;

  let baseUrl = fallbackOrigin;
  if (reqOrigin && isOriginAllowed(reqOrigin)) {
    baseUrl = reqOrigin;
  } else {
    const rawBase = (process.env.APP_URL || '').trim();
    if (rawBase && rawBase !== 'MY_APP_URL') {
      try {
        const parsed = new URL(rawBase);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          baseUrl = parsed.origin;
        }
      } catch {
        baseUrl = fallbackOrigin;
      }
    }
  }

  const url = new URL(baseUrl);
  url.searchParams.set('invite', inviteId);
  url.searchParams.set('code', inviteCode);
  return url.toString();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16kb' }));

  // Domain-aware CORS guard for API routes (explicitly permitting https://1attend.max7.work)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('Origin');
    if (origin && isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    } else if (origin) {
      res.status(403).json({ ok: false, error: 'Origin not allowed' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'OneAttend',
      emailConfigured: isEmailProviderConfigured(),
      terminalConfigured: isTerminalConfigured(),
    });
  });

  app.post('/api/invites/send-email', async (req: Request, res: Response) => {
    const authUser = await verifyFirebaseBearerToken(req.header('Authorization'));
    if (!authUser) {
      res.status(401).json({
        delivered: false,
        configured: isEmailProviderConfigured(),
        error: '認証が必要です。Googleアカウントでログインした状態でお試しください。',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const toEmail = typeof body.toEmail === 'string' ? body.toEmail.trim().toLowerCase() : '';
    const groupName = typeof body.groupName === 'string' ? stripHeaderBreaks(body.groupName, 80) : '';
    const inviterName = typeof body.inviterName === 'string' ? stripHeaderBreaks(body.inviterName, 80) : authUser.email;
    const label = typeof body.label === 'string' ? stripHeaderBreaks(body.label, 60) : '';
    const inviteId = typeof body.inviteId === 'string' ? body.inviteId.trim() : '';
    const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim().toUpperCase() : '';

    if (
      !isValidEmail(toEmail) ||
      !groupName ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(inviteId) ||
      !/^[A-Z0-9]{6,16}$/.test(inviteCode)
    ) {
      res.status(400).json({
        delivered: false,
        configured: isEmailProviderConfigured(),
        error: '招待メールの入力パラメータが不正です。',
      });
      return;
    }

    if (!isEmailProviderConfigured()) {
      res.json({
        delivered: false,
        configured: false,
        message: 'メール送信プロバイダー（SMTP または RESEND_API_KEY）が未設定のため、アプリ内通知とQRコードのみ発行しました。',
      });
      return;
    }

    const shareLink = resolveSafeInviteUrl(req, inviteId, inviteCode);
    const subject = `【OneAttend / ${groupName}】出欠管理グループへの招待`;
    const textBody = [
      `${groupName} の出欠管理グループ（OneAttend）へ招待されました。`,
      `招待者: ${inviterName} (${authUser.email})`,
      label ? `割り当て: ${label}` : '',
      '',
      `1. 下のリンクを開き、${toEmail} のGoogleアカウントでログインしてください:`,
      shareLink,
      '',
      `2. 認証コード: ${inviteCode}`,
    ]
      .filter(Boolean)
      .join('\n');

    const htmlBody = `
      <div style="font-family: 'Outfit', 'Noto Sans JP', sans-serif; color: #0d1b1b; max-width: 560px; line-height: 1.6;">
        <h2 style="font-size: 18px; margin-bottom: 8px; color: #183d3d;">OneAttend · 【${escapeHtml(groupName)}】への参加招待</h2>
        <p style="font-size: 14px; color: #183d3d;">
          ${escapeHtml(inviterName)}（${escapeHtml(authUser.email)}）から、出欠管理グループへの招待が届いています。
          ${label ? `<br/>担当・パート: <strong>${escapeHtml(label)}</strong>` : ''}
        </p>
        <div style="margin: 16px 0; padding: 14px 16px; background: #f0f9f8; border: 1px solid #badcd9; border-radius: 12px;">
          <div style="font-size: 12px; color: #236e6a;">認証コード</div>
          <div style="font-size: 22px; font-weight: 700; letter-spacing: 2px; font-family: monospace; color: #0d1b1b;">
            ${escapeHtml(inviteCode)}
          </div>
        </div>
        <p style="font-size: 14px; color: #183d3d;">
          下のリンクを開き、<strong>${escapeHtml(toEmail)}</strong> のGoogleアカウントでログインするとすぐに参加できます。
        </p>
        <p style="margin: 16px 0;">
          <a href="${escapeHtml(shareLink)}" style="display: inline-block; padding: 10px 18px; background: #0d1b1b; color: #70e4cb; text-decoration: none; border-radius: 12px; font-weight: 600; font-size: 14px;">
            招待リンクを開いて参加する
          </a>
        </p>
      </div>
    `;

    try {
      const resendKey = process.env.RESEND_API_KEY?.trim();
      if (resendKey) {
        const fromAddress = stripHeaderBreaks(
          process.env.SMTP_FROM || 'OneAttend <onboarding@resend.dev>',
          160,
        );
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [toEmail],
            reply_to: authUser.email,
            subject,
            text: textBody,
            html: htmlBody,
          }),
        });
        if (!resp.ok) {
          const detail = await resp.text();
          res.status(502).json({
            delivered: false,
            configured: true,
            error: `Resend送信エラー (${resp.status}): ${detail.slice(0, 120)}`,
          });
          return;
        }
        res.json({ delivered: true, configured: true, provider: 'resend' });
        return;
      }

      const port = Number(process.env.SMTP_PORT || 587);
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST?.trim(),
        port,
        secure: port === 465,
        auth: {
          user: process.env.SMTP_USER?.trim(),
          pass: process.env.SMTP_PASS?.trim(),
        },
      });
      const fromAddress = stripHeaderBreaks(
        process.env.SMTP_FROM || process.env.SMTP_USER || '',
        160,
      );
      await transporter.sendMail({
        from: fromAddress,
        to: toEmail,
        replyTo: authUser.email,
        subject,
        text: textBody,
        html: htmlBody,
      });

      res.json({ delivered: true, configured: true, provider: 'smtp' });
    } catch (err) {
      res.status(502).json({
        delivered: false,
        configured: true,
        error: err instanceof Error ? err.message : 'メール自動送信に失敗しました。',
      });
    }
  });

  registerTerminalRoutes(app, { verifyFirebaseBearerToken });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OneAttend server listening on http://localhost:${PORT}`);
  });
}

void startServer();
