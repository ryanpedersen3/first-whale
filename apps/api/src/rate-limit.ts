import type { NextFunction, Request, Response } from "express";

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 300;
const ipWindow = new Map<string, { count: number; resetAt: number }>();

export function simpleRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip ?? "unknown";
  const now = Date.now();
  const existing = ipWindow.get(key);
  if (!existing || existing.resetAt < now) {
    ipWindow.set(key, { count: 1, resetAt: now + WINDOW_MS });
    next();
    return;
  }

  if (existing.count >= MAX_REQUESTS_PER_WINDOW) {
    res.status(429).json({ message: "Too many requests" });
    return;
  }

  existing.count += 1;
  ipWindow.set(key, existing);
  next();
}
