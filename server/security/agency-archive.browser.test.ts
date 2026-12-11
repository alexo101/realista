import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";

// Uses Chromium with disposable preview fixtures; never runs in the default suite.
test("Super Admin confirms the exact agency name before archiving", {
  skip: process.env.RUN_AGENCY_ARCHIVE_BROWSER !== "1",
  timeout: 60_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN);
  const { db, pool } = await import("../db");
  const { agents, agencies, adminAuditLogs } = await import("@shared/schema");
  const { eq } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const tag = randomUUID(), name = `Browser archive ${tag}`, password = randomUUID();
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const profile = await mkdtemp(join(tmpdir(), "agency-archive-browser-"));
  let adminId: number | undefined, agencyId: number | undefined;
  let browser: ReturnType<typeof spawn> | undefined, socket: WebSocket | undefined;
  try {
    const [admin] = await db.insert(agents).values({
      email: `archive-browser-${tag}@example.test`, password: await hashPassword(password),
      name: "Archive tester", agentType: "super_admin",
    }).returning();
    adminId = admin.id;
    const [agency] = await db.insert(agencies).values({ agencyName: name, city: "Barcelona" }).returning();
    agencyId = agency.id;
    browser = spawn("chromium", ["--headless", "--no-sandbox", "--disable-dev-shm-usage",
      "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
    let port = "";
    for (let i = 0; i < 80 && !port; i++) {
      try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(port, "Chromium did not start");
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(base)}`, { method: "PUT" })).json() as { webSocketDebuggerUrl: string };
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket!.once("open", resolve); socket!.once("error", reject); });
    let seq = 0;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>();
    socket.on("message", data => {
      const event = JSON.parse(data.toString());
      if (!event.id) return;
      const callback = pending.get(event.id); pending.delete(event.id);
      if (event.error) callback?.reject(event.error); else callback?.resolve(event.result);
    });
    const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
      const id = ++seq; pending.set(id, { resolve, reject }); socket!.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression: string) => {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const waitFor = async (expression: string) => {
      for (let i = 0; i < 100; i++) {
        try { if (await evaluate(expression)) return; } catch { /* Navigation may replace the execution context. */ }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      throw new Error(`Timed out waiting for ${expression}`);
    };
    await send("Runtime.enable");
    await waitFor(`location.origin === ${JSON.stringify(base)}`);
    const loginStatus = await evaluate(`(async () => {const r = await fetch('/api/auth/login', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(${JSON.stringify({ email: admin.email, password })})}); const d = await r.json(); if (d.csrfToken) localStorage.setItem('csrfToken',d.csrfToken); return r.status})()`);
    assert.equal(loginStatus, 200);
    await send("Page.navigate", { url: `${base}/super-admin` });
    await waitFor(`document.body.innerText.includes(${JSON.stringify(name)})`);
    assert.ok(await evaluate(`(() => {const row=[...document.querySelectorAll('tr')].find(r=>r.innerText.includes(${JSON.stringify(name)})); const button=[...row.querySelectorAll('button')].find(b=>/Archive|Archivar|Archiver|Archivia/.test(b.textContent)); if(!button)return false; button.click(); return true})()`));
    await waitFor(`!!document.querySelector('[role=dialog]')`);
    assert.equal(await evaluate(`document.querySelector('[role=dialog] button.bg-destructive')?.disabled`), true);
    assert.ok(await evaluate(`(() => {const input=document.querySelector('[role=dialog] input'); const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set; setter.call(input,${JSON.stringify(name)}); input.dispatchEvent(new Event('input',{bubbles:true})); return true})()`));
    await waitFor(`document.querySelector('[role=dialog] button.bg-destructive')?.disabled === false`);
    await evaluate(`document.querySelector('[role=dialog] button.bg-destructive').click()`);
    await waitFor(`!document.querySelector('[role=dialog]')`);
    assert.ok((await db.select().from(agencies).where(eq(agencies.id, agencyId)))[0].deletedAt);
  } finally {
    socket?.close();
    if (browser && browser.exitCode === null) {
      const exited = new Promise<void>(resolve => browser!.once("exit", () => resolve()));
      browser.kill("SIGTERM");
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3_000))]);
    }
    if (adminId) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = $1 AND sess->'user'->>'isClient' = 'false'`, [String(adminId)]);
      await db.delete(adminAuditLogs).where(eq(adminAuditLogs.actorId, adminId));
      await db.delete(agents).where(eq(agents.id, adminId));
    }
    if (agencyId) await db.delete(agencies).where(eq(agencies.id, agencyId));
    await pool.end();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
