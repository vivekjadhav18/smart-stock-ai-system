import nodemailer from 'nodemailer';

export interface EmailSendResult {
  configured: boolean;
  status: 'SENT' | 'PENDING_MANUAL' | 'FAILED';
  messageId: string;
  detail: string;
}

export function getEmailIntegrationStatus(): {
  configured: boolean;
  host: string;
  from: string;
} {
  const host = process.env.SMTP_HOST?.trim() || '';
  const user = process.env.SMTP_USER?.trim() || '';
  const pass = process.env.SMTP_PASS?.trim() || '';
  const from = process.env.SMTP_FROM?.trim() || process.env.COMPANY_CONTACT_EMAIL?.trim() || 'procurement@smartstock-plant.example';
  return {
    configured: Boolean(host && user && pass),
    host: host || 'Not configured',
    from,
  };
}

export async function sendSupplierEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<EmailSendResult> {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || '587');
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  const from = process.env.SMTP_FROM?.trim() || process.env.COMPANY_CONTACT_EMAIL?.trim() || 'procurement@smartstock-plant.example';

  if (!host || !user || !pass) {
    return {
      configured: false,
      status: 'PENDING_MANUAL',
      messageId: '',
      detail: 'SMTP integration is not configured. Marked as Pending / Manual Communication so it can be sent externally or configured via environment secrets.',
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port: Number.isFinite(port) ? port : 587,
      secure: port === 465,
      auth: { user, pass },
    });

    const info = await transporter.sendMail({
      from,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });

    return {
      configured: true,
      status: 'SENT',
      messageId: info.messageId || '',
      detail: `Email delivered to ${params.to}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    console.error('Supplier email error:', err);
    return {
      configured: true,
      status: 'FAILED',
      messageId: '',
      detail: `SMTP delivery failed: ${message}`,
    };
  }
}
