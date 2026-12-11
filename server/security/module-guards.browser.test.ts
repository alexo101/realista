import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";

test("an open dashboard removes access when visibility changes", {
  skip: process.env.RUN_MODULE_GUARDS_BROWSER !== "1",
  timeout: 60_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN);
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents } = await import("@shared/schema");
  const { eq } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const tag = randomUUID(), password = randomUUID(), base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const profile = await mkdtemp(join(tmpdir(), "module-guards-browser-"));
  let agentId: number | undefined, agencyId: number | undefined;
  let browser: ReturnType<typeof spawn> | undefined, socket: WebSocket | undefined;
  try {
    const [agent] = await db.insert(agents).values({
      email: `visibility-browser-${tag}@example.test`, password: await hashPassword(password),
      name: "Visibility tester", agentType: "agency_member",
    }).returning();
    agentId = agent.id;
    const [agency] = await db.insert(agencies).values({ agencyName: `Visibility ${tag}`, city: "Barcelona" }).returning();
    agencyId = agency.id;
    await db.insert(agencyAgents).values({ agencyId, agencyUuid: agency.uuid, agentId, agentUuid: agent.uuid, role: "admin" });
    browser = spawn("chromium", ["--headless", "--no-sandbox", "--disable-dev-shm-usage",
      "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
    let port = "";
    for (let i = 0; i < 80 && !port; i++) {
      try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(port);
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
      for (let i = 0; i < 160; i++) {
        try { if (await evaluate(expression)) return; } catch { /* Browser navigation replaces the execution context. */ }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      throw new Error(`Timed out waiting for ${expression}`);
    };
    await send("Runtime.enable");
    await waitFor(`location.origin === ${JSON.stringify(base)}`);
    const status = await evaluate(`(async () => { const r=await fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ email: agent.email, password })})}); const d=await r.json(); if(d.csrfToken)localStorage.setItem('csrfToken',d.csrfToken); return r.status })()`);
    assert.equal(status, 200);
    await send("Page.navigate", { url: `${base}/gestionar/${agent.uuid}/clientes` });
    await waitFor(`location.pathname.endsWith('/clientes') && !!document.querySelector('[data-tour="section-clientes"]')`);
    await db.update(agencies).set({ sectionVisibility: { clients: false } }).where(eq(agencies.id, agencyId));
    await waitFor(`!document.querySelector('[data-tour="sidebar-clientes"]') && !document.querySelector('[data-tour="section-clientes"]') && !location.pathname.endsWith('/clientes')`);
    assert.equal(await evaluate(`fetch('/api/clients?agentId=${agent.id}').then(r => r.status)`), 403);
    await db.update(agencies).set({ sectionVisibility: {} }).where(eq(agencies.id, agencyId));
    await waitFor(`!!document.querySelector('[data-tour="sidebar-clientes"]')`);
  } finally {
    socket?.close();
    if (browser && browser.exitCode === null) {
      const exited = new Promise<void>(resolve => browser!.once("exit", () => resolve()));
      browser.kill("SIGTERM");
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3_000))]);
    }
    if (agentId) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = $1 AND sess->'user'->>'isClient' = 'false'`, [String(agentId)]);
      await db.delete(agencyAgents).where(eq(agencyAgents.agentId, agentId));
      await db.delete(agents).where(eq(agents.id, agentId));
    }
    if (agencyId) await db.delete(agencies).where(eq(agencies.id, agencyId));
    await pool.end();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
