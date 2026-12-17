import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import session from "express-session";
import { ensureCsrfToken, protectSessionWrites, regenerateLoginSession, sessionCookieName, sessionCookieOptions } from "./session-security";

test("password login rotates session and CSRF; authenticated writes need the new token", async () => {
  const app = express();
  const options = sessionCookieOptions(false);
  app.use(session({ secret: "test-session-secret", resave: false, saveUninitialized: false, name: sessionCookieName, cookie: options }));
  app.use("/api", protectSessionWrites);
  app.get("/api/token", (req, res) => res.json({ token: ensureCsrfToken(req) }));
  app.post("/api/login", async (req, res) => {
    await regenerateLoginSession(req);
    (req.session as session.Session & { user: number }).user = 1;
    res.json({ token: ensureCsrfToken(req) });
  });
  app.post("/api/logout", (req, res) => req.session.destroy(() => res.clearCookie(sessionCookieName, options).sendStatus(204)));
  app.post("/api/write", (_req, res) => res.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}/api/`;
    const cookie = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];
    const before = await fetch(origin + "token");
    const { token: oldToken } = await before.json();
    const after = await fetch(origin + "login", { method: "POST", headers: { cookie: cookie(before) } });
    const { token } = await after.json();
    assert.notEqual(cookie(before), cookie(after));
    assert.notEqual(oldToken, token);
    const write = (path: string, csrf: string) => fetch(origin + path, {
      method: "POST", headers: { cookie: cookie(after), "x-csrf-token": csrf },
    });
    assert.equal((await write("write", oldToken)).status, 403);
    assert.equal((await write("write", token)).status, 204);
    const logout = await write("logout", token);
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get("set-cookie")!, /^connect\.sid=;.*Expires=Thu, 01 Jan 1970/);
  } finally {
    server.close();
  }
});
