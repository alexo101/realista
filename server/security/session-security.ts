import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";

export const sessionCookieName = "connect.sid";

export function sessionCookieOptions(secure: boolean) {
  return { path: "/", secure, httpOnly: true, sameSite: secure ? "strict" as const : "lax" as const };
}

export function ensureCsrfToken(req: Request): string {
  const session = (req as any).session;
  return session.csrfToken ??= randomUUID();
}

export function requireCsrfForStateChange(req: Request, res: Response, next: NextFunction): void {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const expected = (req as any).session?.csrfToken;
  if (!expected || req.header("x-csrf-token") !== expected) {
    res.status(403).json({ message: "CSRF token inválido" });
    return;
  }
  next();
}

export function protectSessionWrites(req: Request, res: Response, next: NextFunction): void {
  if ((req as any).session?.user) return requireCsrfForStateChange(req, res, next);
  next();
}

export async function regenerateLoginSession(req: Request) {
  await new Promise<void>((resolve, reject) => {
    (req as any).session.regenerate((error: Error | null) => error ? reject(error) : resolve());
  });
}
