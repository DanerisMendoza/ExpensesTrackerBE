const bcrypt = require('bcrypt');
const crypto = require('crypto');
const express = require('express');
const router = express.Router();

import { Request, Response } from 'express';
import { UserModel } from './model';
import { mailConfigured, sendMail } from '@api/utils/mail';

const CODE_MINUTES = 15; // how long a reset code works
const MAX_ATTEMPTS = 5; // wrong codes allowed before the code stops working
const RESEND_SECONDS = 60; // wait between two codes for the same account

const GENERIC = 'If that account exists, we sent a 6-digit code to its email.';

/** Finds a user by username or email (case-insensitive email). */
async function findUser(login: string) {
    const value = String(login || '').trim();
    if (!value) return null;
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return UserModel.findOne({
        $or: [{ username: value }, { email: { $regex: `^${escaped}$`, $options: 'i' } }],
    });
}

/**
 * Step 1: send a 6-digit code to the account's email.
 * Always answers the same way so it can't be used to find out which accounts exist.
 */
router.post('/forgotPassword', async (req: Request, res: Response) => {
    try {
        const user = await findUser(req.body.login ?? req.body.email ?? req.body.username);
        if (!user || !user.email) {
            return res.json({ message: GENERIC, status: 200 });
        }
        const sentAt = user.reset_sent_at ? new Date(user.reset_sent_at).getTime() : 0;
        const wait = Math.ceil((sentAt + RESEND_SECONDS * 1000 - Date.now()) / 1000);
        if (wait > 0) {
            return res.status(429).json({ message: `Please wait ${wait} seconds before asking for another code.` });
        }

        const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
        user.reset_code_hash = await bcrypt.hash(code, 10);
        user.reset_expires = new Date(Date.now() + CODE_MINUTES * 60 * 1000);
        user.reset_attempts = 0;
        user.reset_sent_at = new Date();
        await user.save();

        if (mailConfigured()) {
            await sendMail(
                user.email,
                `Your Expenses Tracker reset code: ${code}`,
                `Hi ${user.name || user.username},\n\nYour password reset code is ${code}.\nIt works for ${CODE_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email. Your password stays the same.`,
                `<p>Hi ${user.name || user.username},</p><p>Your password reset code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>It works for ${CODE_MINUTES} minutes.</p><p style="color:#666">If you didn't ask for this, you can ignore this email. Your password stays the same.</p>`,
            );
        } else if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
            // Local development without SMTP: show the code in the terminal so the flow can be tested.
            console.log(`[forgotPassword] SMTP not set up. Reset code for ${user.username}: ${code}`);
        } else {
            console.error('[forgotPassword] SMTP_HOST / SMTP_USER / SMTP_PASS are not set, cannot email the code.');
            return res.status(503).json({ message: 'Password reset email is not set up on the server yet.' });
        }
        return res.json({ message: GENERIC, status: 200 });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: "Couldn't send the code. Try again in a moment." });
    }
});

/** Step 2: check the code and set the new password. */
router.post('/resetPassword', async (req: Request, res: Response) => {
    try {
        const { code, newPassword } = req.body;
        if (!newPassword || String(newPassword).length < 8) {
            return res.status(400).json({ message: 'New password needs at least 8 characters.' });
        }
        const user = await findUser(req.body.login ?? req.body.email ?? req.body.username);
        const invalid = () => res.status(400).json({ message: 'The code is wrong or has expired. Ask for a new one.' });
        if (!user || !user.reset_code_hash || !user.reset_expires) return invalid();
        if (new Date(user.reset_expires).getTime() < Date.now() || (user.reset_attempts ?? 0) >= MAX_ATTEMPTS) {
            return invalid();
        }
        const ok = await bcrypt.compare(String(code || '').trim(), user.reset_code_hash);
        if (!ok) {
            user.reset_attempts = (user.reset_attempts ?? 0) + 1;
            await user.save();
            const left = MAX_ATTEMPTS - user.reset_attempts;
            return res.status(400).json({
                message: left > 0 ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new one.',
            });
        }

        user.password = await bcrypt.hash(String(newPassword), 10);
        user.reset_code_hash = undefined;
        user.reset_expires = undefined;
        user.reset_attempts = undefined;
        user.reset_sent_at = undefined;
        await user.save();
        // username lets the apps log straight in when the user typed their email
        return res.json({ message: 'Password changed. You can log in now.', username: user.username, status: 200 });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: 'Internal server error' });
    }
});

export default router;
