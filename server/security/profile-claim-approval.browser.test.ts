import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import WebSocket from "ws";

test("claimant can save a private profile and an administrator can inspect it", {
  skip: process.env.RUN_CLAIM_APPROVAL_BROWSER !== "1",
  timeout: 80_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN);
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents, profileClaims } = await import("@shared/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const tag = randomUUID(), password = `Browser${randomUUID()}!aA1`;
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const profile = await mkdtemp(join(tmpdir(), "claim-browser-"));
  let ids: number[] = [], claimId: number | undefined, agencyId: number | undefined;
  let browser: ReturnType<typeof spawn> | undefined, socket: WebSocket | undefined;
  try {
    const hash = await hashPassword(password);
    const [owner, target, admin] = await db.insert(agents).values([
      { name: "Claim browser", email: `claim-owner-${tag}@example.invalid`, password: hash },
      { name: `Browser target ${tag}`, email: `claim-target-${tag}@example.invalid`, password: null },
      { name: "Claim administrator", email: `claim-admin-${tag}@example.invalid`, password: hash, agentType: "super_admin" },
    ]).returning();
    ids = [owner.id, target.id, admin.id];
    const [agency] = await db.insert(agencies).values({
      agencyName: `Browser agency ${tag}`,
      businessType: "social_landlord",
    }).returning();
    agencyId = agency.id;
    await db.insert(agencyAgents).values({
      agencyId: agency.id, agencyUuid: agency.uuid, agentId: target.id, agentUuid: target.uuid, role: "member",
    });
    const [claim] = await db.insert(profileClaims).values({
      profileType: "agent", agentId: target.id, ownerUserType: "agent", ownerUserId: owner.id,
      status: "verified", approvalStatus: "pending", approvalSubmittedAt: new Date(),
    }).returning();
    claimId = claim.id;
    browser = spawn("chromium", ["--headless", "--no-sandbox", "--disable-dev-shm-usage",
      "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
    let port = "";
    for (let i = 0; i < 80 && !port; i++) {
      try { port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]; }
      catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    assert.ok(port);
    const targetPage = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(base)}`, { method: "PUT" })).json() as { webSocketDebuggerUrl: string };
    socket = new WebSocket(targetPage.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket!.once("open", resolve); socket!.once("error", reject); });
    let seq = 0;
    const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
    socket.on("message", raw => {
      const event = JSON.parse(raw.toString()); if (!event.id) return;
      const callback = pending.get(event.id); pending.delete(event.id);
      if (event.error) callback?.reject(new Error(event.error.message)); else callback?.resolve(event.result);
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
        try { if (await evaluate(expression)) return; } catch { /* Navigation replaces the context. */ }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      throw new Error(`Timed out waiting for ${expression}`);
    };
    const click = async (selector: string) => {
      const point = await evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)}); if(!element)return null; element.scrollIntoView({block:'center'}); const r=element.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      assert.ok(point, `missing ${selector}`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
    };
    const clickText = async (text: string) => {
      const point = await evaluate(`(() => { const element=[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent?.trim()===${JSON.stringify(text)}); if(!element)return null; const r=element.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      assert.ok(point, `missing option ${text}`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
    };
    const login = async (email: string) => evaluate(`(async () => { const r=await fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(${JSON.stringify({ email, password })})}); const d=await r.json(); if(d.csrfToken)localStorage.setItem('csrfToken',d.csrfToken); return r.status })()`);
    await send("Runtime.enable");
    await waitFor(`location.origin === ${JSON.stringify(base)}`);
    assert.equal(await login(owner.email), 200);
    await send("Page.navigate", { url: `${base}/mis-solicitudes` });
    await waitFor(`!!document.querySelector('[data-testid="claim-editor-${claim.id}"]')`);
    await evaluate(`(() => { const input=document.querySelector('[data-testid="claim-field-name"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Private browser name'); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await evaluate(`document.querySelector('[data-testid="claim-editor-${claim.id}"] form').requestSubmit()`);
    let saved = false;
    for (let i = 0; i < 60 && !saved; i++) {
      saved = (await db.select().from(profileClaims).where(eq(profileClaims.id, claim.id)))[0]?.approvalDraft?.name === "Private browser name";
      if (!saved) await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.ok(saved, "private changes were saved from the browser");
    assert.equal((await db.select().from(agents).where(eq(agents.id, target.id)))[0].name, target.name);
    assert.equal(await login(admin.email), 200);
    await send("Page.navigate", { url: `${base}/super-admin` });
    await waitFor(`!!document.querySelector('[data-testid="tab-access-management"]')`);
    const tab = await evaluate(`(() => { const r=document.querySelector('[data-testid="tab-access-management"]').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: tab.x, y: tab.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: tab.x, y: tab.y, button: "left", clickCount: 1 });
    await waitFor(`!!document.querySelector('[data-testid="claim-review-open-${claim.id}"]')`);
    await evaluate(`document.querySelector('[data-testid="claim-review-open-${claim.id}"]').click()`);
    await waitFor(`document.querySelector('[role="dialog"]')?.innerText.includes('Private browser name')`);
    await click('[data-testid="claim-review-close"]');
    await waitFor(`!document.querySelector('[data-testid="claim-review-close"]')`);
    await evaluate(`(() => { const input=document.querySelector('[data-testid="super-admin-users-search"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(target.email)}); input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    await waitFor(`[...document.querySelectorAll('tbody tr')].some(row=>row.innerText.includes(${JSON.stringify(target.email)}) && row.innerText.includes('Social Landlord'))`);
    await click('[data-testid="open-professional-provision"]');
    await waitFor(`!!document.querySelector('[data-testid="agency-business-type"]')`);
    assert.equal(await evaluate(`document.querySelector('[data-testid="agency-business-type"]').value`), "", "business type has no default");
    assert.equal(await evaluate(`document.querySelectorAll('[data-testid="agency-business-type"] option').length`), 4, "blank plus three allowed choices");
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-testid="agency-business-type"] option')).slice(1).map(option=>option.textContent.trim())`), [
      "Real Estate Agency and Management",
      "Property Developer and Building Contractor",
      "Social Landlord",
    ]);
    await evaluate(`(() => { const select=document.querySelector('[data-testid="agency-business-type"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'social_landlord'); select.dispatchEvent(new Event('change',{bubbles:true})); })()`);
    await waitFor(`document.querySelector('[data-testid="agency-business-type"]').value === 'social_landlord'`);
    await click('[data-testid="provision-kind"]');
    await waitFor(`!![...document.querySelectorAll('[role="option"]')].find(e=>e.textContent?.trim()==='Independent agent')`);
    await clickText("Independent agent");
    await waitFor(`!document.querySelector('[data-testid="agency-business-type"]')`);
    await click('[data-testid="provision-kind"]');
    await waitFor(`!![...document.querySelectorAll('[role="option"]')].find(e=>e.textContent?.trim()==='Agency')`);
    await clickText("Agency");
    await waitFor(`document.querySelector('[data-testid="agency-business-type"]')?.value === ''`);
  } finally {
    socket?.close();
    if (browser && browser.exitCode === null) {
      const exited = new Promise<void>(resolve => browser!.once("exit", () => resolve()));
      browser.kill("SIGTERM");
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    if (claimId) await db.delete(profileClaims).where(eq(profileClaims.id, claimId));
    if (agencyId) {
      await db.delete(agencyAgents).where(eq(agencyAgents.agencyId, agencyId));
      await db.delete(agencies).where(eq(agencies.id, agencyId));
    }
    if (ids.length) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = ANY($1::text[]) AND sess->'user'->>'isClient' = 'false'`, [ids.map(String)]);
      await db.delete(agents).where(inArray(agents.id, ids));
    }
    await pool.end();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
