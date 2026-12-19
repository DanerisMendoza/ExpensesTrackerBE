const nodemailer = require('nodemailer');

/**
 * Sends email through any SMTP server (Gmail app password, Brevo, Mailtrap, ...).
 * Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and optionally MAIL_FROM in .env / Vercel.
 */
let transporter: any = null;

export const mailConfigured = () => Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

function getTransporter() {
    if (!transporter) {
        const port = Number(process.env.SMTP_PORT || 587);
        transporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port,
            secure: port === 465, // 465 = TLS from the start, 587 = STARTTLS
            auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        });
    }
    return transporter;
}

export async function sendMail(to: string, subject: string, text: string, html?: string) {
    const from = process.env.MAIL_FROM || `Expenses Tracker <${process.env.SMTP_USER}>`;
    await getTransporter().sendMail({ from, to, subject, text, html });
}
