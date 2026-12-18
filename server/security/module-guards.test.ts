import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Integration test runs only against the preview database and removes its fixtures.
test("module restrictions and ownership are enforced on current sessions", {
  skip: process.env.RUN_MODULE_GUARDS_INTEGRATION !== "1",
  timeout: 90_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN);
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents, clients, clientFavoriteAgents, adminAuditLogs, properties, agentEvents, agentTasks, inquiries, conversationMessages, reviews, propertyContracts, propertyIncidents, propertyDocuments } = await import("@shared/schema");
  const { eq, inArray } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const tag = randomUUID(), password = randomUUID(), hash = await hashPassword(password);
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}`;
  const agentIds: number[] = [], agencyIds: number[] = [], clientIds: number[] = [], propertyIds: string[] = [];
  const inquiryIds: number[] = [];
  let reviewId: number | undefined;
  try {
    const [a, colleague, outsider, superAdmin, unaffiliated] = await db.insert(agents).values([
      { email: `guard-a-${tag}@example.test`, name: "A", password: hash, agentType: "agency_member" },
      { email: `guard-b-${tag}@example.test`, name: "B", password: hash, agentType: "agency_member" },
      { email: `guard-c-${tag}@example.test`, name: "C", password: hash, agentType: "agency_member" },
      { email: `guard-admin-${tag}@example.test`, name: "Admin", password: hash, agentType: "super_admin" },
      { email: `guard-unaffiliated-${tag}@example.test`, name: "Unaffiliated" },
    ]).returning();
    agentIds.push(a.id, colleague.id, outsider.id, superAdmin.id, unaffiliated.id);
    const [agency, otherAgency] = await db.insert(agencies).values([
      { agencyName: `Guard ${tag}`, slug: `guard-${tag}`, city: "Barcelona" },
      { agencyName: `Other ${tag}`, slug: `guard-other-${tag}`, city: "Barcelona" },
    ]).returning();
    agencyIds.push(agency.id, otherAgency.id);
    await db.insert(agencyAgents).values([
      { agentId: a.id, agentUuid: a.uuid, agencyId: agency.id, agencyUuid: agency.uuid, role: "admin" },
      { agentId: colleague.id, agentUuid: colleague.uuid, agencyId: agency.id, agencyUuid: agency.uuid, role: "member" },
      { agentId: outsider.id, agentUuid: outsider.uuid, agencyId: otherAgency.id, agencyUuid: otherAgency.uuid, role: "admin" },
    ]);
    const [ownClient, sharedClient, foreignClient] = await db.insert(clients).values([
      { name: "Own", email: `guard-client-a-${tag}@example.test`, phone: "123", agentId: a.id, password: hash },
      { name: "Shared", email: `guard-client-b-${tag}@example.test`, phone: "123", agentId: colleague.id },
      { name: "Foreign", email: `guard-client-c-${tag}@example.test`, phone: "123", agentId: outsider.id, password: hash },
    ]).returning();
    clientIds.push(ownClient.id, sharedClient.id, foreignClient.id);
    await db.insert(clientFavoriteAgents).values({ clientId: ownClient.id, agentId: a.id });
    const [ownProperty, foreignProperty] = await db.insert(properties).values([
      { agentId: a.id, agencyId: agency.id, slug: `guard-p-${tag}`, title: "Own fixture", description: "Fixture", address: "Fixture", type: "Vivienda", operationType: "Venta", price: 1, neighborhood: "Eixample", isActive: true, isDraft: false },
      { agentId: outsider.id, agencyId: otherAgency.id, slug: `guard-q-${tag}`, title: "Foreign fixture", description: "Fixture", address: "Fixture", type: "Vivienda", operationType: "Venta", price: 1, neighborhood: "Eixample", isActive: true, isDraft: false },
    ]).returning();
    propertyIds.push(ownProperty.uuid, foreignProperty.uuid);
    const [event] = await db.insert(agentEvents).values({ agentId: a.id, clientId: ownClient.id, eventType: "Visita", eventDate: "2026-12-20", eventTime: "12:00" }).returning();
    const [foreignEvent] = await db.insert(agentEvents).values({ agentId: outsider.id, clientId: foreignClient.id, eventType: "Visita", eventDate: "2026-12-20", eventTime: "12:00" }).returning();
    const [ownTask] = await db.insert(agentTasks).values({
      agentId: a.id, agencyId: agency.id, name: "Guard task fixture",
      dueDate: "2026-12-20", dueTime: "12:00", clientId: ownClient.id, propertyUuid: ownProperty.uuid,
    }).returning();
    const [inquiry] = await db.insert(inquiries).values({ agentId: a.id, propertyUuid: ownProperty.uuid, name: ownClient.name, email: ownClient.email, phone: ownClient.phone, message: "Fixture" }).returning();
    inquiryIds.push(inquiry.id);
    const [contract] = await db.insert(propertyContracts).values({ propertyUuid: foreignProperty.uuid, tenantName: "Fixture", duration: "1", startDate: "2026-01-01", endDate: "2027-01-01", rentPrice: 1 }).returning();
    const [incident] = await db.insert(propertyIncidents).values({ propertyUuid: ownProperty.uuid, title: "Fixture" }).returning();
    const [document] = await db.insert(propertyDocuments).values({ propertyUuid: ownProperty.uuid, documentType: "fixture", fileName: "fixture", fileUrl: `/property-documents/${tag}.pdf`, uploadDate: "2026-01-01" }).returning();
    const [review] = await db.insert(reviews).values({ targetId: a.id, targetType: "agent", confirmed: true, reviewerEmail: ownClient.email, confirmationToken: tag,
      areaKnowledge: "5", priceNegotiation: "5", treatment: "5", punctuality: "5", propertyKnowledge: "5", rating: "5" }).returning();
    reviewId = review.id;
    const login = async (email: string) => {
      const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      assert.equal(r.status, 200, `login ${email}`);
      const body = await r.json() as { csrfToken: string };
      return { cookie: r.headers.get("set-cookie")!.split(";")[0], csrf: body.csrfToken };
    };
    const actor = await login(a.email), peer = await login(colleague.email), foreign = await login(outsider.email), client = await login(ownClient.email), admin = await login(superAdmin.email);
    const request = (path: string, session?: typeof actor, method = "GET", body?: unknown) => fetch(base + path, {
      method, headers: { ...(session ? { cookie: session.cookie, "x-csrf-token": session.csrf } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const favoriteAgentsPath = `/api/clients/${ownClient.id}/favorites/agents`;
    assert.equal((await request(favoriteAgentsPath)).status, 401);
    assert.equal((await request(favoriteAgentsPath, await login(foreignClient.email))).status, 403);
    assert.equal((await request(favoriteAgentsPath, actor)).status, 403);
    const favoriteResponse = await request(favoriteAgentsPath, client);
    assert.equal(favoriteResponse.status, 200);
    const favoriteAgents = await favoriteResponse.json() as Array<Record<string, unknown>>;
    assert.deepEqual(favoriteAgents.map(agent => agent.id), [a.id]);
    for (const key of ["email", "password", "invitationToken", "invitationExpiresAt"]) {
      assert.ok(!(key in favoriteAgents[0]), `favorite response must not contain ${key}`);
    }

    const favoriteWrite = `/api/clients/favorites/agents/${a.uuid}`;
    assert.equal((await request(favoriteWrite, undefined, "POST", { favorite: true })).status, 401);
    assert.equal((await request(favoriteWrite, { ...client, csrf: "" }, "POST", { favorite: true })).status, 403);
    assert.equal((await request(favoriteWrite, client, "POST", { favorite: true, clientId: foreignClient.id })).status, 403);
    assert.equal((await (await request(favoriteWrite, client, "POST", { favorite: false })).json()).isFavorite, false);
    await Promise.all([true, true].map(async favorite => {
      const response = await request(favoriteWrite, client, "POST", { favorite });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).isFavorite, true);
    }));
    assert.equal((await (await request(favoriteAgentsPath, client)).json()).length, 1);

    const membershipPath = "/api/agency-agents";
    const membership = { agencyId: agency.id, agentId: unaffiliated.id, role: "member" };
    assert.equal((await request(membershipPath, undefined, "POST", membership)).status, 401);
    assert.equal((await request(membershipPath, { ...actor, csrf: "" }, "POST", membership)).status, 403);
    assert.equal((await request(membershipPath, peer, "POST", membership)).status, 403);
    assert.equal((await request(membershipPath, foreign, "POST", membership)).status, 403);
    assert.equal((await request(membershipPath, actor, "POST", { ...membership, role: "admin" })).status, 403);
    const created = await request(membershipPath, actor, "POST", { agencyId: agency.id, agentEmail: unaffiliated.email });
    assert.equal(created.status, 201);
    const createdMembership = await created.json() as { id: number; agentId: number; role: string };
    assert.equal(createdMembership.agentId, unaffiliated.id);
    assert.equal(createdMembership.role, "member");
    const deletePath = `${membershipPath}/${createdMembership.id}`;
    assert.equal((await request(deletePath, undefined, "DELETE")).status, 401);
    assert.equal((await request(deletePath, { ...actor, csrf: "" }, "DELETE")).status, 403);
    assert.equal((await request(deletePath, peer, "DELETE")).status, 403);
    assert.equal((await request(deletePath, foreign, "DELETE")).status, 403);
    assert.equal((await request(deletePath, actor, "DELETE")).status, 204);
    assert.equal((await db.select().from(agencyAgents).where(eq(agencyAgents.id, createdMembership.id))).length, 0);

    const invitePath = "/api/agents/invite";
    const invitation = { agencyId: String(agency.id), name: "Existing", surname: "Agent", email: unaffiliated.email };
    assert.equal((await request(invitePath, undefined, "POST", invitation)).status, 401);
    assert.equal((await request(invitePath, { ...actor, csrf: "" }, "POST", invitation)).status, 403);
    assert.equal((await request(invitePath, client, "POST", invitation)).status, 403);
    assert.equal((await request(invitePath, peer, "POST", invitation)).status, 403);
    assert.equal((await request(invitePath, foreign, "POST", invitation)).status, 403);
    const adminInvite = await request(invitePath, actor, "POST", { ...invitation, role: "admin" });
    assert.equal(adminInvite.status, 400);
    assert.deepEqual(await adminInvite.json(), { message: "Datos de invitación inválidos" });
    const authorizedInvite = await request(invitePath, actor, "POST", invitation);
    assert.equal(authorizedInvite.status, 400);
    assert.deepEqual(await authorizedInvite.json(), { message: "Ya existe un usuario con este correo electrónico" });

    for (const suffix of [
      "agents", `agents/${a.uuid}/status`, `agents/status?agentIds=${a.id}`,
      "agencies", `agencies/${agency.uuid}/status`, `agencies/status?agencyIds=${agency.id}`,
      "properties", `properties/${ownProperty.uuid}/status`, `properties/batch?propertyIds=${ownProperty.uuid}`,
    ]) {
      const path = `/api/clients/${ownClient.id}/favorites/${suffix}`;
      assert.equal((await request(path)).status, 401, suffix);
      assert.equal((await request(path, actor)).status, 403, suffix);
      assert.equal((await request(path.replace(`/${ownClient.id}/`, `/${foreignClient.id}/`), client)).status, 403, suffix);
      assert.equal((await request(path, client)).status, 200, suffix);
    }

    for (const identifier of [ownProperty.uuid, ownProperty.slug]) {
      const detail = `/api/properties/${identifier}`;
      const publicResponse = await request(detail);
      assert.equal(publicResponse.status, 200);
      const publicListing = await publicResponse.json();
      assert.equal(publicListing.address, ownProperty.neighborhood);
      assert.equal(publicListing.moderationStatus, undefined);
      const managerResponse = await request(detail, actor);
      assert.equal(managerResponse.headers.get("cache-control"), "private, no-store");
      assert.equal((await managerResponse.json()).address, ownProperty.address);
    }
    const detail = `/api/properties/${ownProperty.uuid}`;
    await db.update(properties).set({ isDraft: true }).where(eq(properties.uuid, ownProperty.uuid));
    assert.equal((await request(detail)).status, 404);
    assert.equal((await request(detail, actor)).status, 200);
    const publicList = await (await request(`/api/properties?agentId=${a.id}`)).json() as Array<{ uuid: string }>;
    assert.ok(!publicList.some(property => property.uuid === ownProperty.uuid));
    await db.update(properties).set({ isDraft: false }).where(eq(properties.uuid, ownProperty.uuid));

    assert.equal((await request("/api/generate-description", undefined, "POST", {})).status, 401);
    assert.equal((await request("/api/generate-description", client, "POST", {})).status, 400);
    assert.equal((await request("/api/generate-description", actor, "POST", { neighborhood: "x".repeat(161) })).status, 400);
    assert.equal((await request("/api/admin/fix-geocoding", undefined, "POST")).status, 401);
    assert.equal((await request("/api/admin/fix-geocoding", actor, "POST")).status, 403);
    assert.equal((await request("/api/admin/fix-geocoding", { ...admin, csrf: "" }, "POST")).status, 403);

    const cases = [
      { section: "clients", path: `/api/clients?agentId=${a.id}` },
      { section: "calendar", path: `/api/agents/${a.id}/events` },
      { section: "tasks", path: `/api/agents/${a.id}/tasks` },
      { section: "messages", path: `/api/conversations/agent/${a.id}` },
      { section: "reviews", path: `/api/reviews/manage?userId=${a.id}` },
      { section: "propertyManager", path: `/api/properties/${ownProperty.uuid}/contracts` },
      { section: "workdayControl", path: "/api/work-sessions/today" },
      { section: "absenceControl", path: "/api/absence-requests/mine" },
    ] as const;
    for (const { section, path } of cases) {
      assert.equal((await request(path)).status, 401, `${section} signed out`);
      assert.equal((await request(path, actor)).status, 200, `${section} enabled`);
      await db.update(agencies).set({ sectionVisibility: { [section]: false } }).where(eq(agencies.id, agency.id));
      await db.update(agents).set({ sectionVisibility: { [section]: true } }).where(eq(agents.id, a.id));
      assert.equal((await request(path, actor)).status, 403, `${section} agency restriction`);
      const [pathname, query] = path.split("?");
      const variant = `${pathname.toUpperCase()}/${query ? `?${query}` : ""}`;
      assert.equal((await request(variant, actor)).status, 403, `${section} mixed URL restriction`);
      await db.update(agencies).set({ sectionVisibility: {} }).where(eq(agencies.id, agency.id));
      await db.update(agents).set({ sectionVisibility: { [section]: false } }).where(eq(agents.id, a.id));
      assert.equal((await request(path, actor)).status, 403, `${section} individual restriction`);
      await db.update(agents).set({ sectionVisibility: {} }).where(eq(agents.id, a.id));
    }
    for (const path of [
      "/api/clients/", "/API/CLIENTS", `/API/AGENTS/${a.id}/EVENTS/`,
      `/api/clients/${ownClient.id}/`, `/API/INQUIRIES/${inquiry.id}/`,
      `/api/PROPERTIES/${ownProperty.uuid}/CONTRACTS/`,
      `/Property-Documents/${tag}.pdf`,
    ]) {
      assert.equal((await request(path)).status, 401, `URL variant must require login: ${path}`);
    }
    for (const [path, method] of [
      [`/api/clients/${ownClient.id}x`, "GET"],
      [`/api/agents/${a.id}x/clients`, "GET"],
      [`/api/agent-events/${event.id}x`, "PATCH"],
      [`/api/inquiries/${inquiry.id}x`, "GET"],
      [`/api/conversations/${inquiry.id}x/messages`, "POST"],
      [`/api/properties/${ownProperty.uuid}/contracts/${contract.id}x`, "PATCH"],
      [`/api/incidents/${incident.id}x/updates`, "GET"],
      ["/api/work-sessions/history?agentId=bad", "GET"],
      ["/api/absence-approvers/bad", "PUT"],
    ] as const) {
      assert.equal((await request(path, actor, method, method === "GET" ? undefined : {})).status, 400, `malformed identifier: ${path}`);
    }
    assert.equal((await request("/api/clients/send-properties", actor, "POST", {})).status, 400, "valid route is not mistaken for a client ID");
    assert.equal((await request("/api/clients/register", undefined, "POST", {
      name: "Fixture", email: ownClient.email, phone: "123",
    })).status, 400, "public registration reaches duplicate-account validation");
    assert.equal((await request(`/api/clients/${ownClient.id}`, actor)).status, 200);
    assert.equal((await request(`/api/clients/${ownClient.id}`, foreign)).status, 403);
    assert.equal((await request(`/api/clients/${ownClient.id}`, client)).status, 200);
    assert.equal((await request(`/api/clients/${foreignClient.id}`, client)).status, 403);
    assert.equal((await request(`/api/agents/${a.id}/review-request`, actor, "POST", {})).status, 400, "review requests require a selected client");
    assert.equal((await request(`/api/agents/${a.id}/review-request`, actor, "POST", { clientId: foreignClient.id })).status, 403, "agents cannot request reviews from another agent's client");
    const ownPayload = await (await request(`/api/clients/${ownClient.id}`, actor)).json() as Record<string, unknown>;
    assert.equal(ownPayload.password, undefined);
    assert.equal((await request(`/api/clients/${sharedClient.id}`, actor)).status, 200);
    await db.update(agencies).set({ sectionVisibility: { clientSharing: false } }).where(eq(agencies.id, agency.id));
    assert.equal((await request(`/api/clients/${sharedClient.id}`, actor)).status, 403, "agency sharing restriction also applies to admins");
    assert.equal((await request(`/api/clients/${ownClient.id}`, actor)).status, 200);
    await db.update(agencies).set({ sectionVisibility: {} }).where(eq(agencies.id, agency.id));
    await db.update(agents).set({ sectionVisibility: { clientSharing: false } }).where(eq(agents.id, a.id));
    assert.equal((await request(`/api/clients/${sharedClient.id}`, actor)).status, 403);
    await db.update(agents).set({ sectionVisibility: {} }).where(eq(agents.id, a.id));
    assert.equal((await request(`/api/agents/${a.id}/clients`, foreign)).status, 403);
    assert.equal((await request(`/api/agents/${a.id}/events`, peer)).status, 403);
    assert.equal((await request(`/api/agents/${a.id}/tasks`, peer)).status, 403, "agent task list is private");
    assert.equal((await request(`/api/agent-tasks/${ownTask.id}`, peer)).status, 404, "another agent's task cannot be opened");
    assert.equal((await request(`/api/agent-tasks/${ownTask.id}`, actor)).status, 200);
    const createdTaskResponse = await request("/api/agent-tasks", actor, "POST", {
      name: "Created through API",
      dueDate: "2026-12-21",
      dueTime: "13:00",
      clientId: ownClient.id,
      propertyUuid: ownProperty.uuid,
      agentId: outsider.id,
      agencyId: otherAgency.id,
    });
    assert.equal(createdTaskResponse.status, 201, "agent may create a task linked to accessible records");
    const createdTask = await createdTaskResponse.json() as { id: number; agentId: number; agencyId: number; status: string; completedAt: string | null };
    assert.equal(createdTask.agentId, a.id, "owner is derived from the authenticated session");
    assert.equal(createdTask.agencyId, agency.id, "agency is derived from the authenticated session");
    assert.equal(createdTask.status, "todo");
    const firstTaskPage = await (await request(`/api/agents/${a.id}/tasks?sort=deadline&limit=1&page=1`, actor)).json() as { tasks: Array<{ id: number }>; total: number };
    const secondTaskPage = await (await request(`/api/agents/${a.id}/tasks?sort=deadline&limit=1&page=2`, actor)).json() as { tasks: Array<{ id: number }>; total: number };
    assert.ok(firstTaskPage.total >= 2, "task list returns the unpaged total");
    assert.equal(firstTaskPage.tasks.length, 1);
    assert.equal(secondTaskPage.tasks.length, 1);
    assert.notEqual(firstTaskPage.tasks[0].id, secondTaskPage.tasks[0].id, "database pagination has no duplicates");
    const calendarPageUrls = [1, 2, 3].map(page =>
      `/api/agents/${a.id}/calendar-items?page=${page}&limit=1`,
    );
    const calendarPages = await Promise.all(calendarPageUrls.map(async url => {
      const response = await request(url, actor);
      assert.equal(response.status, 200);
      return response.json() as Promise<{ items: Array<{ kind: string; event?: { id: number }; task?: { id: number } }>; total: number }>;
    }));
    assert.ok(calendarPages.every(page => page.total >= 3), "combined Calendar reports the count across event and task records");
    const calendarKeys = calendarPages.flatMap(page => page.items.map(item =>
      item.kind === "event" ? `event-${item.event?.id}` : `task-${item.task?.id}`,
    ));
    assert.equal(calendarKeys.length, 3);
    assert.equal(new Set(calendarKeys).size, 3, "combined Calendar pages contain no duplicate or skipped rows");
    assert.equal((await request("/api/agent-tasks", actor, "POST", {
      name: "Foreign client", dueDate: "2026-12-21", dueTime: "13:00", clientId: foreignClient.id,
    })).status, 403, "task cannot link to a client outside current CRM access");
    assert.equal((await request("/api/agent-tasks", actor, "POST", {
      name: "Foreign property", dueDate: "2026-12-21", dueTime: "13:00", propertyUuid: foreignProperty.uuid,
    })).status, 403, "task cannot link to another agency's property");
    assert.equal((await request("/api/agent-tasks", actor, "POST", {
      name: "   ", dueDate: "2026-12-21", dueTime: "13:00",
    })).status, 400, "backend rejects a blank task name");
    const completionResponses = await Promise.all([
      request(`/api/agent-tasks/${createdTask.id}`, actor, "PATCH", { status: "completed" }),
      request(`/api/agent-tasks/${createdTask.id}`, actor, "PATCH", { status: "completed" }),
    ]);
    assert.ok(completionResponses.every(response => response.status === 200));
    const completionResults = await Promise.all(completionResponses.map(response =>
      response.json() as Promise<{ completedAt: string | null }>,
    ));
    assert.ok(completionResults[0].completedAt);
    assert.equal(completionResults[1].completedAt, completionResults[0].completedAt, "concurrent completion preserves one timestamp");
    const reopenedResponse = await request(`/api/agent-tasks/${createdTask.id}`, actor, "PATCH", { status: "in_progress" });
    assert.equal((await reopenedResponse.json() as { completedAt: string | null }).completedAt, null, "reopening clears the completion timestamp");
    assert.equal((await request(`/api/agent-events/${foreignEvent.id}`, actor, "PATCH", { comments: "not allowed" })).status, 403);
    assert.equal((await request(`/api/agent-events/${event.id}`, actor, "PATCH", { comments: "allowed" })).status, 200);
    assert.equal((await request(`/api/conversations/agent/${a.id}`, foreign)).status, 403);
    const summaries = await request(`/api/conversations/agent/${a.id}?limit=1`, actor);
    assert.equal(summaries.status, 200);
    const summaryPage = await summaries.json();
    assert.equal(summaryPage.items.length, 1);
    assert.equal(summaryPage.items[0].messages, undefined);
    const historyPath = `/api/conversations/${inquiry.id}/messages?limit=1`;
    assert.equal((await request(historyPath, foreign)).status, 403);
    const history = await request(historyPath, actor);
    assert.equal(history.status, 200);
    assert.equal((await history.json()).items.length, 1);
    const [otherInquiry] = await db.insert(inquiries).values({
      agentId: a.id, propertyUuid: ownProperty.uuid, name: ownClient.name, email: ownClient.email,
      phone: ownClient.phone, message: "Newer inquiry", createdAt: new Date(inquiry.createdAt.getTime() + 1_000),
    }).returning();
    inquiryIds.push(otherInquiry.id);
    const [firstReply, secondReply] = await db.insert(conversationMessages).values([2_000, 3_000].map(offset => ({
      inquiryId: inquiry.id, senderId: a.id, senderName: a.name ?? "Agent", senderType: "agent",
      content: `Reply ${offset}`, createdAt: new Date(inquiry.createdAt.getTime() + offset),
    }))).returning();
    const latestThreads = await (await request(`/api/conversations/agent/${a.id}?limit=1`, actor)).json();
    assert.equal(latestThreads.items[0].id, inquiry.id);
    assert.equal(latestThreads.items[0].lastMessage, secondReply.content);
    const threadCursor = new URLSearchParams({
      beforeActivity: latestThreads.nextCursor.activity, beforeId: String(latestThreads.nextCursor.id),
    });
    const olderThreads = await (await request(`/api/conversations/agent/${a.id}?limit=1&${threadCursor}`, actor)).json();
    assert.equal(olderThreads.items[0].id, otherInquiry.id);
    const newestMessages = await (await request(historyPath, actor)).json();
    assert.deepEqual(newestMessages.items.map((item: { id: number }) => item.id), [secondReply.id]);
    const oldestMessages = await (await request(`${historyPath}&before=${newestMessages.nextBefore}`, actor)).json();
    assert.deepEqual(oldestMessages.items.map((item: { id: number }) => item.id), [0, firstReply.id]);
    assert.equal(oldestMessages.items[0].content, inquiry.message);
    assert.equal(oldestMessages.nextBefore, null);
    assert.equal((await request(`/api/properties?agentId=${a.id}&limit=101`)).status, 400);
    assert.equal((await request(`/api/conversations/client/${encodeURIComponent(ownClient.email)}`, client)).status, 200);
    assert.equal((await request(`/api/inquiries/${inquiry.id}`, actor)).status, 200);
    assert.equal((await request(`/api/inquiries/${inquiry.id}`, foreign)).status, 403);
    assert.equal((await request(`/api/conversations/${inquiry.id}/messages`, foreign, "POST", { content: "forged", senderType: "agent" })).status, 403);
    assert.equal((await request(`/api/conversations/${inquiry.id}/messages`, client, "POST", { content: "forged", senderType: "agent" })).status, 403);
    assert.equal((await request(`/api/properties/${foreignProperty.uuid}/contracts`, actor)).status, 403);
    assert.equal((await request(`/api/properties/${ownProperty.uuid}/contracts/${contract.id}`, actor, "PATCH", { tenantName: "forged" })).status, 403);
    assert.equal((await request(`/api/properties/${ownProperty.uuid}/documents`, actor)).status, 200);
    assert.equal((await request(`/api/properties/${ownProperty.uuid}/documents/${document.id}`, foreign, "DELETE")).status, 403);
    assert.equal((await request(`/property-documents/${tag}.pdf`, foreign)).status, 403);
    const upload = (files: Blob[]) => {
      const form = new FormData();
      for (const file of files) form.append("document", file);
      return fetch(base + "/api/property-documents/upload-direct", {
        method: "POST", headers: { cookie: actor.cookie, "x-csrf-token": actor.csrf }, body: form,
      });
    };
    const invalidPdf = new Blob(["not a PDF"], { type: "application/pdf" });
    assert.equal((await upload([invalidPdf])).status, 415);
    assert.equal((await upload([invalidPdf, invalidPdf])).status, 400);
    assert.equal((await request(`/api/incidents/${incident.id}/updates`, actor)).status, 200);
    assert.equal((await request(`/api/incidents/${incident.id}/updates`, foreign)).status, 403);
    await db.update(agents).set({ sectionVisibility: { propertyManager: false } }).where(eq(agents.id, a.id));
    assert.equal((await request(`/api/property-documents/upload-direct`, actor, "POST")).status, 403);
    assert.equal((await request(`/api/incidents/${incident.id}/updates`, actor)).status, 403);
    assert.equal((await request(`/api/properties/${ownProperty.uuid}/documents`, actor)).status, 403);
    await db.update(agents).set({ sectionVisibility: {} }).where(eq(agents.id, a.id));
    assert.equal((await request(`/api/work-sessions/history?agentId=${outsider.id}`, actor)).status, 403);
    assert.equal((await request(`/api/absence-approvers/${outsider.id}`, actor, "PUT", { approverId: a.id })).status, 403);
    assert.equal((await request(`/api/reviews/manage?userId=${outsider.id}`, actor)).status, 403);
    assert.equal((await request(`/api/clients/${foreignClient.id}`, admin)).status, 200, "Super Admin support exception");
    assert.equal((await request(`/api/properties/${ownProperty.uuid}`)).status, 200, "public listing remains available");
    const publicAgent = await (await request(`/api/agents/${a.id}`)).json() as Record<string, unknown>;
    assert.equal(publicAgent.password, undefined);
    assert.equal(publicAgent.invitationToken, undefined);
    assert.equal(publicAgent.sectionVisibility, undefined);
    const publicTeam = await (await request(`/api/agencies/${agency.id}/agents`)).json() as Array<Record<string, unknown>>;
    assert.equal(publicTeam.find(item => item.id === a.id)?.password, undefined);
    const publicReviews = await (await request(`/api/agents/${a.id}/reviews`)).json() as Array<Record<string, unknown>>;
    assert.ok(publicReviews.some(item => item.id === reviewId), "public reviews remain available");
    assert.equal(publicReviews[0].confirmationToken, undefined);
    assert.equal(publicReviews[0].reviewerEmail, undefined);
  } finally {
    if (reviewId) await db.delete(reviews).where(eq(reviews.id, reviewId));
    if (inquiryIds.length) {
      await db.delete(conversationMessages).where(inArray(conversationMessages.inquiryId, inquiryIds));
      await db.delete(inquiries).where(inArray(inquiries.id, inquiryIds));
    }
    if (propertyIds.length) await db.delete(properties).where(inArray(properties.uuid, propertyIds));
    if (agentIds.length) await db.delete(agentTasks).where(inArray(agentTasks.agentId, agentIds));
    if (agentIds.length) await db.delete(agentEvents).where(inArray(agentEvents.agentId, agentIds));
    if (clientIds.length) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = ANY($1::text[]) AND sess->'user'->>'isClient' = 'true'`, [clientIds.map(String)]);
      await db.delete(clients).where(inArray(clients.id, clientIds));
    }
    if (agentIds.length) {
      await pool.query(`DELETE FROM session WHERE sess->'user'->>'id' = ANY($1::text[]) AND sess->'user'->>'isClient' = 'false'`, [agentIds.map(String)]);
      await db.delete(agencyAgents).where(inArray(agencyAgents.agentId, agentIds));
      await db.delete(adminAuditLogs).where(inArray(adminAuditLogs.actorId, agentIds));
      await db.delete(agents).where(inArray(agents.id, agentIds));
    }
    if (agencyIds.length) await db.delete(agencies).where(inArray(agencies.id, agencyIds));
    await pool.end();
  }
});
