const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

import jwt from 'jsonwebtoken';
import { Request, Response } from 'express';
import { ExpensesModel } from '@api/modules/expenses/model';
import verifyToken from '@api/utils/auth';
import { permissionsTypes } from '@api/modules/user/types';

// ---------------------------------------------------------------------------
// Gemini config (free API key from https://aistudio.google.com/app/apikey)
// ---------------------------------------------------------------------------
// GEMINI_MODEL can be a comma-separated list: the first is preferred, the rest
// are fallbacks used when a model is overloaded, rate limited or unavailable.
const DEFAULT_MODELS = 'gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite';
const GEMINI_MODELS = () =>
    (process.env.GEMINI_MODEL || DEFAULT_MODELS).split(',').map((m) => m.trim()).filter(Boolean);
const GEMINI_URL = (model: string) =>
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const RETRYABLE = [429, 500, 503, 504];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY = 20;

type ChatMessage = { role: 'user' | 'model'; text: string };

// ---------------------------------------------------------------------------
// Tools the model can call. Every tool is scoped to the logged-in user.
// ---------------------------------------------------------------------------
const functionDeclarations = [
    {
        name: 'list_expenses',
        description:
            "Find the user's expenses. Use this to look up an expense's id before updating or deleting it, or to answer questions about spending.",
        parameters: {
            type: 'OBJECT',
            properties: {
                search: { type: 'STRING', description: 'Case-insensitive text to match in the title' },
                from: { type: 'STRING', description: 'Start date (YYYY-MM-DD), inclusive' },
                to: { type: 'STRING', description: 'End date (YYYY-MM-DD), inclusive' },
                limit: { type: 'INTEGER', description: 'Max results (default 10, max 50)' },
            },
        },
    },
    {
        name: 'summarize_expenses',
        description: 'Get the total amount and number of expenses, optionally filtered by title text and date range.',
        parameters: {
            type: 'OBJECT',
            properties: {
                search: { type: 'STRING' },
                from: { type: 'STRING', description: 'Start date (YYYY-MM-DD), inclusive' },
                to: { type: 'STRING', description: 'End date (YYYY-MM-DD), inclusive' },
            },
        },
    },
    {
        name: 'add_expense',
        description: 'Create a new expense for the user.',
        parameters: {
            type: 'OBJECT',
            properties: {
                title: { type: 'STRING', description: 'Short description, e.g. "Coffee"' },
                amount: { type: 'NUMBER', description: 'Amount spent (positive number)' },
                spent_at: { type: 'STRING', description: 'Date spent (YYYY-MM-DD). Defaults to today.' },
            },
            required: ['title', 'amount'],
        },
    },
    {
        name: 'update_expense',
        description: 'Update an existing expense by id. Only pass the fields that change.',
        parameters: {
            type: 'OBJECT',
            properties: {
                id: { type: 'STRING', description: 'The expense _id (from list_expenses)' },
                title: { type: 'STRING' },
                amount: { type: 'NUMBER' },
                spent_at: { type: 'STRING', description: 'YYYY-MM-DD' },
            },
            required: ['id'],
        },
    },
    {
        name: 'delete_expense',
        description: 'Delete an expense by id.',
        parameters: {
            type: 'OBJECT',
            properties: {
                id: { type: 'STRING', description: 'The expense _id (from list_expenses)' },
            },
            required: ['id'],
        },
    },
];

const buildFilter = (userId: string, args: any) => {
    const filter: any = { user_id: userId };
    if (args.search) {
        const escaped = String(args.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.title = { $regex: escaped, $options: 'i' };
    }
    if (args.from || args.to) {
        filter.spent_at = {};
        if (args.from) filter.spent_at.$gte = new Date(`${args.from}T00:00:00Z`);
        if (args.to) filter.spent_at.$lte = new Date(`${args.to}T23:59:59.999Z`);
    }
    return filter;
};

const formatExpense = (e: any) => ({
    id: String(e._id),
    title: e.title,
    amount: e.amount,
    spent_at: e.spent_at ? new Date(e.spent_at).toISOString().slice(0, 10) : null,
});

const isValidId = (id: any) => typeof id === 'string' && mongoose.Types.ObjectId.isValid(id);

// Returns [result, didChangeData]
const runTool = async (name: string, args: any, userId: string): Promise<[any, boolean]> => {
    switch (name) {
        case 'list_expenses': {
            const limit = Math.min(Math.max(parseInt(args.limit) || 10, 1), 50);
            const rows = await ExpensesModel.find(buildFilter(userId, args)).sort({ spent_at: -1 }).limit(limit);
            return [{ count: rows.length, expenses: rows.map(formatExpense) }, false];
        }
        case 'summarize_expenses': {
            const [agg] = await ExpensesModel.aggregate([
                { $match: buildFilter(userId, args) },
                { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
            ]);
            return [{ total: agg?.total || 0, count: agg?.count || 0 }, false];
        }
        case 'add_expense': {
            const amount = Number(args.amount);
            if (!args.title || !Number.isFinite(amount) || amount < 0) {
                return [{ error: 'A title and a non-negative amount are required.' }, false];
            }
            const saved = await new ExpensesModel({
                user_id: userId,
                title: String(args.title),
                amount,
                spent_at: args.spent_at ? new Date(args.spent_at) : new Date(),
            }).save();
            return [{ created: formatExpense(saved) }, true];
        }
        case 'update_expense': {
            if (!isValidId(args.id)) return [{ error: 'Invalid expense id. Use list_expenses to find it.' }, false];
            const updates: any = {};
            if (args.title !== undefined) updates.title = String(args.title);
            if (args.amount !== undefined) updates.amount = Number(args.amount);
            if (args.spent_at !== undefined) updates.spent_at = new Date(args.spent_at);
            if (!Object.keys(updates).length) return [{ error: 'No fields to update.' }, false];
            const updated = await ExpensesModel.findOneAndUpdate(
                { _id: args.id, user_id: userId },
                { $set: updates },
                { new: true, runValidators: true }
            );
            if (!updated) return [{ error: 'Expense not found.' }, false];
            return [{ updated: formatExpense(updated) }, true];
        }
        case 'delete_expense': {
            if (!isValidId(args.id)) return [{ error: 'Invalid expense id. Use list_expenses to find it.' }, false];
            const deleted = await ExpensesModel.findOneAndDelete({ _id: args.id, user_id: userId });
            if (!deleted) return [{ error: 'Expense not found.' }, false];
            return [{ deleted: formatExpense(deleted) }, true];
        }
        default:
            return [{ error: `Unknown tool ${name}` }, false];
    }
};

const systemInstruction = () => {
    // APP_TIMEZONE decides what "today"/"yesterday" mean (don't use TZ: Vercel sets it to ":UTC")
    let today: string;
    try {
        today = new Date().toLocaleDateString('en-CA', { timeZone: process.env.APP_TIMEZONE || 'Asia/Manila' });
    } catch {
        today = new Date().toISOString().slice(0, 10);
    }
    return `You are the assistant inside an expenses tracker app. Today is ${today}.
You help the user add, update, delete and look up their expenses using the provided tools.
Rules:
- Always use tools to read or change data; never invent expenses or ids.
- To update or delete, first call list_expenses to find the id. If more than one expense matches, show the matches (title, amount, date) and ask which one.
- Resolve relative dates like "yesterday" or "last friday" using today's date, and send dates as YYYY-MM-DD.
- If the amount or title is missing when adding, ask for it.
- After a change, confirm briefly what was done (title, amount, date).
- Keep replies short and friendly. Do not mention ids unless asked. Do not assume a currency symbol unless the user uses one.`;
};

const requestGemini = async (model: string, contents: any[]) => {
    const res = await fetch(GEMINI_URL(model), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY as string },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction() }] },
            contents,
            tools: [{ functionDeclarations }],
        }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
        const msg = data?.error?.message || `Gemini request failed (${res.status})`;
        const err: any = new Error(msg);
        err.status = res.status;
        throw err;
    }
    return data;
};

// Tries each model in order, retrying once on temporary errors before moving on.
// `startAt` lets a multi-step tool conversation stay on the model that answered
// (thought signatures from one model aren't valid for another).
const callGemini = async (contents: any[], startAt = 0, pinned = false) => {
    const models = GEMINI_MODELS();
    const candidates = pinned ? [models[startAt]] : models.slice(startAt);
    let lastError: any;
    for (let i = 0; i < candidates.length; i++) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const data = await requestGemini(candidates[i], contents);
                return { data, modelIndex: startAt + i };
            } catch (err: any) {
                lastError = err;
                const temporary = RETRYABLE.includes(err.status);
                console.warn(`Gemini ${candidates[i]} failed (${err.status}): ${err.message}`);
                if (temporary && attempt === 0) {
                    await sleep(1000);
                    continue;
                }
                // 404 = model not available to this key; temporary errors = try next model
                if (temporary || err.status === 404) break;
                throw err;
            }
        }
    }
    throw lastError;
};

router.post(
    '/chat',
    verifyToken([permissionsTypes.admin, permissionsTypes.endUser]),
    async (req: Request, res: Response) => {
        if (!process.env.GEMINI_API_KEY) {
            return res.status(503).json({ message: 'GEMINI_API_KEY is not set on the server.' });
        }

        // Take the user id from the (already verified) token, never from the body
        const token = req.headers.authorization?.split(' ')[1] || '';
        const userId = (jwt.decode(token) as any)?.id;
        if (!userId) return res.status(401).json({ message: 'Invalid token' });

        const messages: ChatMessage[] = Array.isArray(req.body.messages) ? req.body.messages : [];
        const history = messages
            .filter((m) => (m.role === 'user' || m.role === 'model') && typeof m.text === 'string' && m.text.trim())
            .slice(-MAX_HISTORY);
        if (!history.length || history[history.length - 1].role !== 'user') {
            return res.status(400).json({ message: 'messages must end with a user message' });
        }
        // Gemini requires the conversation to start with a user turn
        while (history.length && history[0].role !== 'user') history.shift();

        const contents: any[] = history.map((m) => ({ role: m.role, parts: [{ text: m.text }] }));
        let changed = false;
        let modelIndex = 0;
        let usedTools = false;

        try {
            for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
                const result = await callGemini(contents, modelIndex, usedTools);
                const data = result.data;
                modelIndex = result.modelIndex;
                const content = data?.candidates?.[0]?.content;
                const parts: any[] = content?.parts || [];
                const calls = parts.filter((p) => p.functionCall);

                if (!calls.length) {
                    const reply = parts.map((p) => p.text || '').join('').trim();
                    return res.json({ reply: reply || "Sorry, I couldn't come up with a reply.", changed });
                }

                // keep the model turn exactly as returned (includes thought signatures)
                contents.push({ role: 'model', parts });
                usedTools = true;
                const responses = [];
                for (const p of calls) {
                    const { name, args } = p.functionCall;
                    let result: any;
                    try {
                        const [out, didChange] = await runTool(name, args || {}, userId);
                        result = out;
                        changed = changed || didChange;
                    } catch (e: any) {
                        result = { error: e.message };
                    }
                    responses.push({ functionResponse: { name, response: result } });
                }
                contents.push({ role: 'user', parts: responses });
            }
            return res.json({ reply: 'That took too many steps. Could you rephrase?', changed });
        } catch (error: any) {
            console.error('Chat error:', error.message);
            const busy = RETRYABLE.includes(error.status);
            const status = busy ? 503 : 500;
            const message = busy
                ? 'The AI assistant is busy right now (free tier limit or high demand). Please try again in a minute.'
                : error.message;
            return res.status(status).json({ message, changed });
        }
    }
);

export default router;
