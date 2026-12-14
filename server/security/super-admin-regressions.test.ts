import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Explicit opt-in: creates and removes isolated fixtures in the preview database.
// Run against a running preview with RUN_SUPER_ADMIN_INTEGRATION=1 npm test.
test("super admin access, history and screening safeguards", {
  skip: process.env.RUN_SUPER_ADMIN_INTEGRATION !== "1",
  timeout: 90_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN, "A preview domain is required");
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents, networks, properties, adminAuditLogs, passwordResetTokens } = await import("@shared/schema");
  const { storage } = await import("../storage");
  const { createPasswordResetToken } = await import("./password-reset");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const password = randomUUID();
  const tag = randomUUID();
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const ids: number[] = [];
  let agencyId: number | undefined;
  let networkId: number | undefined;
  let propertyId: string | undefined;
  try {
    const hash = await hashPassword(password);
    const accounts = [];
    for (const agentType of ["super_admin", "agency_member", "agency_member"]) {
      const [account] = await db.insert(agents).values({
        email: `super-admin-test-${randomUUID()}@example.invalid`, password: hash, agentType, name: "Test",
      }).returning();
      accounts.push(account);
      ids.push(account.id);
    }
    const [agency] = await db.insert(agencies).values({
      agencyName: `Test ${tag}`,
      businessType: "social_landlord",
    }).returning();
    agencyId = agency.id;
    const [network] = await db.insert(networks).values({ name: `Test ${tag}` }).returning();
    networkId = network.id;
    for (let index = 1; index < accounts.length; index++) {
      await db.insert(agencyAgents).values({
        agencyId, agencyUuid: agency.uuid, agentId: accounts[index].id, agentUuid: accounts[index].uuid,
        role: index === 1 ? "admin" : "member",
      });
    }
    async function login(email: string) {
      const response = await fetch(`${base}/api/auth/login`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      const body = await response.json() as { csrfToken: string };
      return { cookie: response.headers.get("set-cookie")!.split(";")[0], csrf: body.csrfToken };
    }
    const admin = await login(accounts[0].email);
    const oldAdmin = await login(accounts[1].email);
    async function request(session: typeof admin, path: string, method = "GET", body?: unknown) {
      const response = await fetch(base + path, {
        method, headers: { cookie: session.cookie, "x-csrf-token": session.csrf, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() as any };
    }
    const users = await request(admin, `/api/super-admin/users?query=${encodeURIComponent(accounts[2].email)}`);
    assert.equal(users.status, 200);
    assert.equal(users.body.items[0].role, "agency_member");
    assert.equal(users.body.items[0].agencyRole, "member");
    assert.equal(users.body.items[0].agencyBusinessType, "social_landlord");
    const roleUrl = `/api/super-admin/users/${accounts[2].id}/role`;
    assert.equal((await request(oldAdmin, roleUrl, "PATCH", { role: "super_admin", confirmChange: true })).status, 403);
    assert.equal((await request(admin, roleUrl, "PATCH", { role: "agency_admin", agencyId, confirmChange: false })).status, 409);
    assert.equal((await request(admin, roleUrl, "PATCH", { role: "agency_admin", agencyId, confirmChange: true })).status, 200);
    assert.equal((await request(oldAdmin, "/api/auth/me")).status, 401);
    assert.equal((await request(admin, roleUrl, "PATCH", { role: "network_admin", networkId, confirmChange: true })).status, 409);
    assert.equal((await request(admin, `/api/super-admin/users/${accounts[1].id}/role`, "PATCH", { role: "network_admin", networkId, confirmChange: true })).status, 200);

    await db.insert(adminAuditLogs).values({
      actorId: accounts[0].id, actorEmail: accounts[0].email, action: "test_redaction",
      targetType: "agent", targetId: String(accounts[2].id),
      beforeState: { secret: "must-not-be-returned", role: "agency_member" },
    });
    const history = await request(admin, `/api/super-admin/action-history?target=${encodeURIComponent(accounts[2].email)}`);
    assert.equal(history.status, 200);
    assert.ok(history.body.items.some((entry: any) => entry.action === "user_role_update"));
    assert.ok(!JSON.stringify(history.body).includes("must-not-be-returned"));
    assert.equal((await request(oldAdmin, "/api/super-admin/action-history")).status, 401);

    const [property] = await db.insert(properties).values({
      agentId: accounts[2].id, title: `Test ${tag}`, description: "Test", address: "Test", type: "Vivienda",
      operationType: "Venta", price: 1, neighborhood: "Eixample", isDraft: false, isActive: false,
      moderationStatus: "scan_error", moderationRevision: randomUUID(), moderationRequestedActive: true,
      imageUrls: ["unsupported-image"], fraudCount: 2, fraudReviewedCount: 0,
    }).returning();
    propertyId = property.uuid;
    const retryUrl = `/api/super-admin/properties/${propertyId}/retry-screening`;
    const attempts = await Promise.all([
      request(admin, retryUrl, "POST", { revision: property.moderationRevision }),
      request(admin, retryUrl, "POST", { revision: property.moderationRevision }),
    ]);
    assert.deepEqual(attempts.map(item => item.status).sort(), [200, 409]);
    const [after] = await db.select().from(properties).where(eq(properties.uuid, propertyId));
    assert.equal(after.moderationStatus, "scan_error");
    assert.equal(after.isActive, false);
    assert.equal(after.fraudCount, 2);
    assert.equal(after.fraudReviewedCount, 0);
    const owner = await login(accounts[2].email);
    await db.update(properties).set({ moderationStatus: "scanning", moderationScanStartedAt: new Date() }).where(eq(properties.uuid, propertyId));
    const ownerRetry = `/api/properties/${propertyId}/moderation/retry`;
    assert.equal((await request(owner, ownerRetry, "POST", {})).status, 409);
    await db.update(properties).set({ moderationScanStartedAt: new Date(Date.now() - 4 * 60_000) }).where(eq(properties.uuid, propertyId));
    assert.equal((await request(owner, ownerRetry, "POST", {})).status, 200);
    const first = createPasswordResetToken(), second = createPasswordResetToken();
    await storage.createPasswordResetToken({ tokenHash: first.tokenHash, userType: "agent", userId: accounts[1].id, purpose: "reset", expiresAt: first.expiresAt });
    await storage.createPasswordResetToken({ tokenHash: second.tokenHash, userType: "agent", userId: accounts[1].id, purpose: "reset", expiresAt: second.expiresAt });
    assert.equal(await storage.getValidPasswordResetToken(first.tokenHash), undefined);
    assert.ok(await storage.resetPasswordWithToken(second.tokenHash, await hashPassword(randomUUID())));
    assert.equal(await storage.resetPasswordWithToken(second.tokenHash, await hashPassword(randomUUID())), undefined);
    assert.equal((await request(admin, `/api/super-admin/users/agent/${accounts[1].id}/status`, "PATCH", { isActive: false })).status, 200);
    assert.equal((await request(admin, `/api/super-admin/users/agent/${accounts[1].id}/recovery`, "POST", {})).status, 409);
  } finally {
    if (propertyId) await db.delete(properties).where(eq(properties.uuid, propertyId));
    if (ids.length) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = ANY($1::text[]) AND sess->'user'->>'isClient' = 'false'`, [ids.map(String)]);
      await db.delete(adminAuditLogs).where(inArray(adminAuditLogs.actorId, ids));
      await db.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userType, "agent"), inArray(passwordResetTokens.userId, ids)));
      if (agencyId) await db.delete(agencyAgents).where(eq(agencyAgents.agencyId, agencyId));
      await db.delete(agents).where(inArray(agents.id, ids));
    }
    if (agencyId) await db.delete(agencies).where(eq(agencies.id, agencyId));
    if (networkId) await db.delete(networks).where(eq(networks.id, networkId));
    await pool.end();
  }
});
