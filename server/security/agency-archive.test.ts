import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Opt in against a running preview only. All records are uniquely named fixtures.
test("agency archiving is authorized, confirmed, audited and preserves related records", {
  skip: process.env.RUN_AGENCY_ARCHIVE_INTEGRATION !== "1",
  timeout: 60_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN);
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents, properties, adminAuditLogs } = await import("@shared/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const tag = randomUUID();
  const password = randomUUID();
  const name = `Archive test ${tag}`;
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const ids: number[] = [];
  let agencyId: number | undefined;
  let propertyUuid: string | undefined;
  try {
    const hash = await hashPassword(password);
    const [superAdmin, agencyAdmin] = await db.insert(agents).values([
      { email: `archive-admin-${tag}@example.test`, name: "Archive", password: hash, agentType: "super_admin" },
      { email: `archive-member-${tag}@example.test`, name: "Member", password: hash, agentType: "agency_member" },
    ]).returning();
    ids.push(superAdmin.id, agencyAdmin.id);
    const [agency] = await db.insert(agencies).values({ agencyName: name, slug: `archive-test-${tag}`, city: "Barcelona" }).returning();
    agencyId = agency.id;
    const [membership] = await db.insert(agencyAgents).values({
      agencyId, agencyUuid: agency.uuid, agentId: agencyAdmin.id, agentUuid: agencyAdmin.uuid, role: "admin",
    }).returning();
    const [property] = await db.insert(properties).values({
      agentId: agencyAdmin.id, agencyId, slug: `archive-property-${tag}`, title: `Property ${tag}`,
      description: "Fixture", address: "Fixture", type: "Vivienda", operationType: "Venta", price: 1,
      neighborhood: "Eixample", isActive: true, isDraft: false,
    }).returning();
    propertyUuid = property.uuid;
    const login = async (email: string) => {
      const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      assert.equal(r.status, 200);
      const body = await r.json() as { csrfToken: string };
      return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: body.csrfToken };
    };
    const admin = await login(superAdmin.email), member = await login(agencyAdmin.email);
    const request = (path: string, session?: typeof admin, body?: unknown, csrf = true) => fetch(base + path, {
      method: "DELETE",
      headers: { "content-type": "application/json", ...(session ? { cookie: session.cookie, ...(csrf ? { "x-csrf-token": session.csrf } : {}) } : {}) },
      body: JSON.stringify(body ?? { confirmAgencyName: name }),
    });
    for (const route of [`/api/admin/agencies/${agencyId}`, `/api/agencies/${agencyId}`]) {
      assert.equal((await request(route)).status, 401);
      assert.equal((await request(route, member)).status, 403);
      assert.equal((await request(route, admin, undefined, false)).status, 403);
      assert.equal((await request(route, admin, { confirmAgencyName: "wrong" })).status, 400);
    }
    assert.equal((await fetch(`${base}/api/agencies/${agencyId}`)).status, 200);
    assert.equal((await fetch(`${base}/api/properties/${propertyUuid}`)).status, 200);
    const searchUrl = `${base}/api/search/agencies?agencyName=${encodeURIComponent(name)}`;
    const beforeSearch = await (await fetch(searchUrl)).json() as Array<{ id: number }>;
    assert.ok(beforeSearch.some(item => item.id === agencyId));
    assert.equal((await request(`/api/admin/agencies/${agencyId}`, admin)).status, 200);
    assert.equal((await request(`/api/agencies/${agencyId}`, admin)).status, 409);
    assert.equal((await fetch(`${base}/api/agencies/${agencyId}`)).status, 404);
    assert.equal((await fetch(`${base}/api/agencies/${agency.slug}/reviews`)).status, 404);
    assert.equal((await fetch(`${base}/api/properties/${propertyUuid}`)).status, 404);
    assert.equal((await fetch(`${base}/api/properties/${property.slug}`)).status, 404);
    const agencySearch = await (await fetch(`${base}/api/agencies/search?agencyName=${encodeURIComponent(name)}`)).json() as Array<{ id: number }>;
    assert.ok(!agencySearch.some(item => item.id === agencyId));
    const afterSearch = await (await fetch(searchUrl)).json() as Array<{ id: number }>;
    assert.ok(!afterSearch.some(item => item.id === agencyId));
    const listingSearch = await (await fetch(`${base}/api/properties?agentId=${agencyAdmin.id}`)).json() as Array<{ uuid: string }>;
    assert.ok(!listingSearch.some(item => item.uuid === propertyUuid));
    assert.equal((await fetch(`${base}/api/auth/me`, { headers: { cookie: member.cookie } })).status, 401);
    await fetch(`${base}/api/agency-agents/${membership.id}`, { method: "DELETE" });
    assert.ok((await db.select().from(agencies).where(eq(agencies.id, agencyId)))[0].deletedAt);
    assert.equal((await db.select().from(properties).where(eq(properties.uuid, propertyUuid))).length, 1);
    assert.equal((await db.select().from(agents).where(eq(agents.id, agencyAdmin.id))).length, 1);
    assert.equal((await db.select().from(agencyAgents).where(eq(agencyAgents.agencyId, agencyId))).length, 1);
    const audits = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.actorId, superAdmin.id));
    assert.equal(audits.filter(item => item.action === "agency_archived" && item.targetId === String(agencyId)).length, 1);
  } finally {
    if (propertyUuid) await db.delete(properties).where(eq(properties.uuid, propertyUuid));
    if (ids.length) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = ANY($1::text[]) AND sess->'user'->>'isClient' = 'false'`, [ids.map(String)]);
      await db.delete(adminAuditLogs).where(inArray(adminAuditLogs.actorId, ids));
      if (agencyId) await db.delete(agencyAgents).where(eq(agencyAgents.agencyId, agencyId));
      await db.delete(agents).where(inArray(agents.id, ids));
    }
    if (agencyId) await db.delete(agencies).where(eq(agencies.id, agencyId));
    await pool.end();
  }
});
