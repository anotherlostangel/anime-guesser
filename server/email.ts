import { APP_PUBLIC_NAME, RESEND_API_KEY, RESEND_FROM } from "./config";

type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text?: string;
};

const RESEND_ENDPOINT = "https://api.resend.com/emails";

export async function sendEmail(input: SendEmailInput): Promise<void> {
  if (!RESEND_API_KEY) {
    // В dev без ключа: пишем в лог. Игнорируется в продакшене (там ключ обязан быть).
    // eslint-disable-next-line no-console
    console.log(`[email:dev] to=${input.to} subject=${input.subject}\n${input.text ?? input.html}`);
    return;
  }

  const response = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [input.to],
      subject: input.subject,
      html: input.html,
      ...(input.text ? { text: input.text } : {}),
    }),
  });

  if (!response.ok) {
    let detail = "";
    try {
      detail = await response.text();
    } catch {
      // ignore
    }
    throw new Error(
      `Resend error ${response.status}: ${detail.slice(0, 500)}`
    );
  }
}

export function buildVerificationEmail(code: string): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Код подтверждения для ${APP_PUBLIC_NAME}`;
  const text = `Ваш код подтверждения: ${code}\n\nКод действует 10 минут.\nЕсли вы не запрашивали регистрацию — просто игнорируйте это письмо.`;
  const html = `
    <!doctype html>
    <html lang="ru">
      <body style="margin:0;padding:24px;background:#0d0d0d;color:#eaeaea;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center"
               style="max-width:480px;width:100%;background:#161616;border-radius:14px;padding:32px;">
          <tr><td>
            <h1 style="margin:0 0 16px;font-size:20px;color:#ffb070;">${APP_PUBLIC_NAME}</h1>
            <p style="margin:0 0 18px;font-size:15px;line-height:1.5;color:#cfcfcf;">
              Ваш код подтверждения регистрации:
            </p>
            <div style="margin:0 0 24px;padding:18px 12px;text-align:center;font-size:28px;
                        letter-spacing:8px;font-weight:700;color:#ff8a3d;background:#0d0d0d;
                        border:1px solid #2a2a2a;border-radius:10px;">
              ${code}
            </div>
            <p style="margin:0 0 8px;font-size:13px;color:#999;">Код действует 10 минут.</p>
            <p style="margin:0;font-size:13px;color:#666;">
              Если вы не запрашивали регистрацию — просто игнорируйте это письмо.
            </p>
          </td></tr>
        </table>
      </body>
    </html>
  `;
  return { subject, html, text };
}
