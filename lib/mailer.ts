import nodemailer from 'nodemailer';

export type EmailDeliveryChannel = 'resend' | 'smtp' | null;

export function getEmailDeliveryChannel(): EmailDeliveryChannel {
  if (process.env.RESEND_API_KEY?.trim()) return 'resend';
  if (process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim()) return 'smtp';
  return null;
}

export function isEmailDeliveryConfigured(): boolean {
  return getEmailDeliveryChannel() !== null;
}

export async function sendVerificationOtpEmail({ email, otp, type }: { email: string; otp: string; type: string }): Promise<void> {
  const isRegisterVerify = type === 'email-verification';
  const subject = isRegisterVerify ? `TransPaper 注册验证码：${otp}` : `TransPaper 验证码：${otp}`;
  const intro = isRegisterVerify ? '您正在验证 TransPaper 注册邮箱，验证码为' : '您的 TransPaper 验证码为';
  const text = `${intro} ${otp}，5 分钟内有效。`;
  const html = `<div lang="zh-CN" style="font-family: sans-serif; color: #0f172a">
    <p>${intro}</p>
    <p style="font-size: 28px; font-weight: bold; letter-spacing: 0.15em">${otp}</p>
    <p>验证码在 5 分钟内有效。</p>
  </div>`;

  const channel = getEmailDeliveryChannel();
  if (channel === 'resend') {
    const apiKey = process.env.RESEND_API_KEY!.trim();
    const from = process.env.EMAIL_FROM?.trim() || process.env.RESEND_FROM?.trim() || 'TransPaper <noreply@tpgofighting.top>';
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email], subject, html, text }),
      signal: AbortSignal.timeout(12_000),
    }).catch((err: unknown) => {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new Error(timedOut ? '连接 Resend 发信服务超时' : '无法连接 Resend 发信服务');
    });
    if (!response.ok) throw new Error(`Resend 发信失败（HTTP ${response.status}）`);
    return;
  }

  if (channel === 'smtp') {
    const host = process.env.SMTP_HOST!.trim();
    const user = process.env.SMTP_USER!.trim();
    const pass = process.env.SMTP_PASS!.trim();
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
    const from = process.env.SMTP_FROM?.trim() || process.env.EMAIL_FROM?.trim() || user;
    try {
      const transporter = nodemailer.createTransport({ host, port, secure, auth: { user, pass } });
      await transporter.sendMail({ from, to: email, subject, html, text });
    } catch {
      throw new Error('SMTP 发信失败');
    }
    return;
  }

  throw new Error('尚未配置邮件发送服务（请配置 RESEND_API_KEY 或 SMTP_* 环境变量）');
}
