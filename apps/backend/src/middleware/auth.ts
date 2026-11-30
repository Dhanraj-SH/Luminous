import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config";

declare global {
    namespace Express {
        interface Request {
            userId?: string;
        }
    }
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7) : header;
    if (!token) return res.status(401).json({ message: "Missing token" });

    try {
        const payload = jwt.verify(token, config.jwtSecret) as { userId?: string };
        if (!payload.userId) return res.status(401).json({ message: "Invalid token" });
        req.userId = payload.userId;
        next();
    } catch {
        return res.status(401).json({ message: "Invalid or expired token" });
    }
}
