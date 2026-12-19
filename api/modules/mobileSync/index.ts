const express = require('express');
const router = express.Router();

import { Request, Response, NextFunction } from 'express';
import { MobileSnapshotModel } from './model'
import verifyToken from '@api/utils/auth'
import { permissionsTypes } from '@api/modules/user/types';

const anyUser = [permissionsTypes.admin, permissionsTypes.endUser];

/** The user always comes from the login token, never from the request body. */
const userFromTokenOnly = (req: Request, _res: Response, next: NextFunction) => {
    if (req.body && typeof req.body === 'object') delete req.body.user_id;
    next();
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Cheap check: which version the cloud has, without downloading the data. */
router.get('/mobileSync/me/status', userFromTokenOnly, verifyToken(anyUser),
    async (req: Request, res: Response) => {
        try {
            const doc = await MobileSnapshotModel.findOne({ user_id: req.body.user_id }, { version: 1, schema: 1, device: 1, updatedAt: 1 }).lean();
            return res.status(200).json({
                version: doc?.version ?? 0,
                schema: doc?.schema ?? null,
                device: doc?.device ?? null,
                updated_at: doc?.updatedAt ?? null,
            });
        } catch (error: any) {
            return res.status(500).json({ message: error.message });
        }
    });

/** Downloads the user's saved mobile data. version 0 and data null = nothing saved yet. */
router.get('/mobileSync/me', userFromTokenOnly, verifyToken(anyUser),
    async (req: Request, res: Response) => {
        try {
            const doc = await MobileSnapshotModel.findOne({ user_id: req.body.user_id }).lean();
            if (!doc) return res.status(200).json({ version: 0, schema: null, device: null, updated_at: null, data: null });
            return res.status(200).json({
                version: doc.version,
                schema: doc.schema,
                device: doc.device,
                updated_at: doc.updatedAt,
                data: doc.data,
            });
        } catch (error: any) {
            return res.status(500).json({ message: error.message });
        }
    });

/**
 * Uploads the phone's data. `base_version` is the cloud version the phone last synced with;
 * if the cloud has moved on since (another phone uploaded), this returns 409 so the phone can ask
 * which copy to keep. `force: true` overwrites anyway.
 */
router.put('/mobileSync/me', userFromTokenOnly, verifyToken(anyUser),
    async (req: Request, res: Response) => {
        try {
            const { user_id, base_version, schema, data, device, force } = req.body;
            if (!isObject(data) || !isObject(data.tables)) {
                return res.status(400).json({ message: 'data.tables is required' });
            }
            if (!Number.isInteger(schema) || schema < 1) {
                return res.status(400).json({ message: 'schema must be a positive whole number' });
            }

            const current = await MobileSnapshotModel.findOne({ user_id }, { version: 1, updatedAt: 1 }).lean();
            const currentVersion: number = current?.version ?? 0;
            const conflict = () => res.status(409).json({
                message: 'Your data was changed on another device since this one last synced',
                version: currentVersion,
                updated_at: current?.updatedAt ?? null,
            });
            if (!force && Number(base_version ?? 0) !== currentVersion) return conflict();

            const fields = { data, schema, device: typeof device === 'string' ? device.slice(0, 60) : '' };
            let saved: any;
            if (!current) {
                try {
                    saved = await MobileSnapshotModel.create({ user_id, version: 1, ...fields });
                } catch (e: any) {
                    if (e?.code === 11000) return conflict(); // another upload created it first
                    throw e;
                }
            } else {
                // Only replaces the version we checked, so two uploads at once can't both win.
                saved = await MobileSnapshotModel.findOneAndUpdate(
                    { user_id, version: currentVersion },
                    { $set: { ...fields, version: currentVersion + 1 } },
                    { new: true },
                ).lean();
                if (!saved) return conflict();
            }
            return res.status(200).json({ version: saved.version, updated_at: saved.updatedAt });
        } catch (error: any) {
            return res.status(500).json({ message: error.message });
        }
    });

export default router;
