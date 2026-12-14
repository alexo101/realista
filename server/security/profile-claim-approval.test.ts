import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

test("claim approval keeps setup private until an atomic Super Admin decision", {
  skip: process.env.RUN_CLAIM_APPROVAL_INTEGRATION !== "1",
  timeout: 90_000,
}, async () => {
  assert.notEqual(process.env.NODE_ENV, "production");
  assert.ok(process.env.REPLIT_DEV_DOMAIN, "preview environment required");
  const express = (await import("express")).default;
  const session = (await import("express-session")).default;
  const { registerRoutes } = await import("../routes");
  const { db, pool } = await import("../db");
  const { agents, agencies, agencyAgents, clients, networks, profileClaims, profileClaimTokens, adminAuditLogs, passwordResetTokens } = await import("@shared/schema");
  const { and, eq, inArray } = await import("drizzle-orm");
  const { hashPassword } = await import("./password");
  const { createProfileClaimToken } = await import("./profile-claims");
  const { createClaimToken } = await import("../services/profileClaimStore");
  const tag = randomUUID(), password = `Fixture${randomUUID()}!aA1`;
  const hash = await hashPassword(password);
  const agentIds: number[] = [], agencyIds: number[] = [], clientIds: number[] = [], claimIds: number[] = [];
  const tokenEmails: string[] = [];
  const networkIds: number[] = [];
  let server: Awaited<ReturnType<typeof registerRoutes>> | undefined;
  try {
    const [owner, target, agencyAdmin, superAdmin, outsider, legacy, newAgent, clientTarget] = await db.insert(agents).values([
      { name: "Claimant", email: `owner-${tag}@example.invalid`, password: hash, agentType: "independent" },
      { name: `Agent ${tag}`, slug: `claim-agent-${tag}`, email: `target-${tag}@example.invalid`, password: null, agentType: "independent" },
      { name: "Agency owner", email: `agency-owner-${tag}@example.invalid`, password: null, agentType: "agency_member" },
      { name: "Administrator", email: `admin-${tag}@example.invalid`, password: hash, agentType: "super_admin" },
      { name: "Outsider", email: `outsider-${tag}@example.invalid`, password: hash, agentType: "independent" },
      { name: `Legacy ${tag}`, slug: `legacy-${tag}`, email: `legacy-${tag}@example.invalid`, password: hash, agentType: "independent" },
      { name: `New agent ${tag}`, slug: `new-agent-${tag}`, email: `new-${tag}@example.invalid`, password: null, agentType: "independent" },
      { name: `Client target ${tag}`, slug: `client-target-${tag}`, email: `client-target-${tag}@example.invalid`, password: null, agentType: "independent" },
    ]).returning();
    agentIds.push(owner.id, target.id, agencyAdmin.id, superAdmin.id, outsider.id, legacy.id, newAgent.id, clientTarget.id);
    const [network] = await db.insert(networks).values({ name: `Network ${tag}`, slug: `claim-network-${tag}` }).returning();
    networkIds.push(network.id);
    const [agency, secondAgency, legacyAgency] = await db.insert(agencies).values([
      { agencyName: `Agency ${tag}`, slug: `claim-agency-${tag}`, city: "Barcelona", networkId: network.id, businessType: "real_estate_agency_and_management" },
      { agencyName: `Second agency ${tag}`, slug: `claim-second-agency-${tag}`, city: "Barcelona", businessType: "social_landlord" },
      { agencyName: `Unclassified ${tag}`, slug: `legacy-agency-${tag}`, city: "Barcelona" },
    ]).returning();
    agencyIds.push(agency.id, secondAgency.id, legacyAgency.id);
    await db.insert(agencyAgents).values({
      agencyId: agency.id, agencyUuid: agency.uuid, agentId: agencyAdmin.id, agentUuid: agencyAdmin.uuid, role: "admin",
    });
    const [client] = await db.insert(clients).values({
      name: "Unrelated client", email: `client-${tag}@example.invalid`, password: hash, phone: "123", agentId: agencyAdmin.id,
    }).returning();
    clientIds.push(client.id);
    const [legacyClaim] = await db.insert(profileClaims).values({
      profileType: "agent", agentId: legacy.id, ownerUserType: "agent", ownerUserId: legacy.id, status: "verified",
    }).returning();
    claimIds.push(legacyClaim.id);
    const [legacyAgencyClaim] = await db.insert(profileClaims).values({
      profileType: "agency", agencyId: legacyAgency.id, ownerUserType: "agent", ownerUserId: owner.id, status: "verified",
    }).returning();
    claimIds.push(legacyAgencyClaim.id);

    const app = express();
    app.use(express.json());
    app.use(session({ secret: randomUUID(), resave: false, saveUninitialized: false }));
    let welcomeEmailsSent = 0;
    server = await registerRoutes(app, {
      sendClaimDecisionEmail: async () => { throw new Error("simulated email outage"); },
      sendProvisionWelcomeEmail: async () => { welcomeEmailsSent++; return true; },
    });
    await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    type Auth = { cookie: string; csrf: string };
    async function request(path: string, auth?: Auth, method = "GET", body?: unknown, csrf = true) {
      return fetch(`${base}${path}`, {
        method, headers: { ...(auth ? { Cookie: auth.cookie, ...(csrf ? { "X-CSRF-Token": auth.csrf } : {}) } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    }
    async function login(email: string): Promise<Auth> {
      const response = await request("/api/auth/login", undefined, "POST", { email, password });
      assert.equal(response.status, 200, "fixture login");
      const data = await response.json() as { csrfToken: string };
      return { cookie: response.headers.get("set-cookie")!.split(";")[0], csrf: data.csrfToken };
    }
    async function issue(type: "agent" | "agency", id: number, email: string) {
      const token = createProfileClaimToken();
      tokenEmails.push(email);
      await createClaimToken({ tokenHash: token.tokenHash, profileType: type, profileId: id,
        sentToEmail: email, origin: "self", expiresAt: token.expiresAt });
      return token.token;
    }
    const ownerAuth = await login(owner.email), adminAuth = await login(superAdmin.email), outsiderAuth = await login(outsider.email);
    assert.equal((await request(`/api/agencies/${legacyAgency.id}`)).status, 200, "legacy unclassified agency with completed claim stays public");
    const legacyMine = await (await request("/api/claims/mine", ownerAuth)).json() as {claims:{id:number}[]};
    assert.ok(legacyMine.claims.some(claim => claim.id === legacyAgencyClaim.id), "completed legacy agency claim remains accessible");
    assert.equal((await request(`/api/claims/mine/${legacyAgencyClaim.id}`, ownerAuth, "PATCH", {agencyName:"Edited legacy agency"})).status, 200);
    const [legacyAfterEdit] = await db.select().from(agencies).where(eq(agencies.id, legacyAgency.id));
    assert.equal(legacyAfterEdit.businessType, null, "profile edits do not invent a legacy classification");
    const noTypeBody = { kind: "agency", email: `missing-type-${tag}@example.invalid`, name: "New", surname: "Owner", agencyName: "Missing type", city: "Barcelona" };
    assert.equal((await request("/api/super-admin/provision", adminAuth, "POST", noTypeBody)).status, 400);
    const invalidTypeBody = { ...noTypeBody, email: `invalid-type-${tag}@example.invalid`, businessType: "other" };
    assert.equal((await request("/api/super-admin/provision", adminAuth, "POST", invalidTypeBody)).status, 400);
    assert.equal(welcomeEmailsSent, 0, "invalid agencies do not trigger welcome email");
    const provisioned = [];
    for (const [index, businessType] of [
      "real_estate_agency_and_management", "property_developer_and_building_contractor", "social_landlord",
    ].entries()) {
      const response = await request("/api/super-admin/provision", adminAuth, "POST", {
        kind: "agency", email: `agency-${index}-${tag}@example.invalid`, name: "Business", surname: `Type${index}`,
        agencyName: `Classified ${index} ${tag}`, city: "Barcelona", language: "en", businessType,
      });
      assert.equal(response.status, 201);
      const result = await response.json() as { agencyId: number; agentId: number };
      agencyIds.push(result.agencyId); agentIds.push(result.agentId);
      const [savedAgency] = await db.select().from(agencies).where(eq(agencies.id, result.agencyId));
      assert.equal(savedAgency.businessType, businessType);
      provisioned.push({ ...result, businessType });
    }
    assert.equal(welcomeEmailsSent, 3, "welcome email only sent after valid agency creation");
    const agentProvision = await request("/api/super-admin/provision", adminAuth, "POST", {
      kind: "agent", email: `provision-agent-${tag}@example.invalid`, name: "Independent", surname: "Agent", language: "en",
    });
    assert.equal(agentProvision.status, 201, "independent agents can still be provisioned without business type");
    const createdAgent = await agentProvision.json() as {agentId: number};
    agentIds.push(createdAgent.agentId);
    const networkProvision = await request("/api/super-admin/provision", adminAuth, "POST", {
      kind: "network", email: `provision-network-${tag}@example.invalid`, name: "Network", surname: "Admin",
      networkName: `Provisioned network ${tag}`, language: "en",
    });
    assert.equal(networkProvision.status, 201, "networks can still be provisioned without business type");
    const createdNetwork = await networkProvision.json() as {networkId:number; agentId:number};
    networkIds.push(createdNetwork.networkId); agentIds.push(createdNetwork.agentId);

    const legacyToken = await issue("agency", legacyAgency.id, agencyAdmin.email);
    assert.equal((await request(`/api/claims/token/${legacyToken}`)).status, 400, "old links to unclassified agencies are invalid");
    assert.equal((await request("/api/claims/complete", ownerAuth, "POST", { token: legacyToken })).status, 400);
    assert.equal((await request("/api/claims/request", undefined, "POST", { type: "agency", profileUuid: legacyAgency.uuid })).status, 409);
    const hiddenSearch = await (await request(`/api/claims/search?type=agency&q=${encodeURIComponent(`Unclassified ${tag}`)}`)).json() as {results:{uuid:string}[]};
    assert.ok(!hiddenSearch.results.some(result => result.uuid === legacyAgency.uuid));
    const legacyClaimsAfterBlockedRequest = await db.select().from(profileClaims).where(eq(profileClaims.agencyId, legacyAgency.id));
    assert.deepEqual(legacyClaimsAfterBlockedRequest.map(claim => claim.id), [legacyAgencyClaim.id], "blocked claim requests do not change completed claims");

    const provisionedAgency = provisioned[0];
    const provisionedAdmin = await db.select().from(agents).where(eq(agents.id, provisionedAgency.agentId));
    const provisionedToken = await issue("agency", provisionedAgency.agencyId, provisionedAdmin[0].email);
    const claimRegistration = await request("/api/claims/register", undefined, "POST", {
      token: provisionedToken, password, confirmPassword: password,
    });
    assert.equal(claimRegistration.status, 200);
    const claimRegistrationData = await claimRegistration.json() as {claimId:number; csrfToken:string};
    claimIds.push(claimRegistrationData.claimId);
    const claimOwnerAuth = {cookie: claimRegistration.headers.get("set-cookie")!.split(";")[0], csrf: claimRegistrationData.csrfToken};
    const savedDuringReview = await request(`/api/claims/mine/${claimRegistrationData.claimId}`,
      claimOwnerAuth, "PATCH", {agencyName:"Setup Classified agency"});
    assert.equal(savedDuringReview.status, 200);
    const typePreserved = await request(`/api/super-admin/profile-claims/${claimRegistrationData.claimId}/review`,
      adminAuth, "POST", {decision:"approved"});
    assert.equal(typePreserved.status, 200);
    const [approvedTypedAgency] = await db.select().from(agencies).where(eq(agencies.id, provisionedAgency.agencyId));
    assert.equal(approvedTypedAgency.businessType, provisionedAgency.businessType, "approval preserves the stored business type");
    assert.equal(approvedTypedAgency.agencyName, "Setup Classified agency");
    assert.equal((await request(`/api/agents/${legacy.id}`)).status, 200, "legacy verified claim stays public");
    assert.equal((await request(`/api/agents/${target.id}`)).status, 200, "unclaimed profile initially public");
    // Populate the search cache before changing visibility.
    await request(`/api/search/agents?agentName=${encodeURIComponent(tag)}`);
    const token = await issue("agent", target.id, target.email);
    const completed = await request("/api/claims/complete", ownerAuth, "POST", { token });
    assert.equal(completed.status, 200);
    const completedData = await completed.json() as { claimId: number; approvalStatus: string };
    claimIds.push(completedData.claimId);
    assert.equal(completedData.approvalStatus, "pending");
    for (const path of [`/api/agents/${target.id}`, `/API/AGENTS/${target.id}/`, `/api/agents/%${target.id.toString().charCodeAt(0).toString(16)}${String(target.id).slice(1)}`]) {
      assert.equal((await request(path)).status, 404, `pending agent hidden at ${path}`);
    }
    const search = await (await request(`/api/search/agents?agentName=${encodeURIComponent(tag)}`)).json() as { id: number }[];
    assert.ok(!search.some(row => row.id === target.id), "cached search must hide pending profiles");
    const claimable = await (await request(`/api/claims/search?type=agent&q=${encodeURIComponent(tag)}`)).json() as { results: { uuid: string }[] };
    assert.ok(!claimable.results.some(item => item.uuid === target.uuid), "claim search must hide pending profiles");
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}`, outsiderAuth, "PATCH", { name: "Stolen" })).status, 404);
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}`, ownerAuth, "PATCH", { name: "Private draft" }, false)).status, 403);
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}`, ownerAuth, "PATCH", { isActive: true })).status, 400);
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}`, ownerAuth, "PATCH", { name: "Private draft", description: "Private setup" })).status, 200);
    assert.equal((await db.select().from(agents).where(eq(agents.id, target.id)))[0].name, target.name, "draft does not change public row");
    assert.equal((await request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, outsiderAuth, "POST", { decision: "approved" })).status, 403);
    assert.equal((await request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, adminAuth, "POST", { decision: "rejected" })).status, 400);
    assert.equal((await request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, adminAuth, "POST", { decision: "rejected", reason: "Please revise" }, false)).status, 403);
    const rejected = await request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, adminAuth, "POST", { decision: "rejected", reason: "Please revise" });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json() as { emailSent: boolean }).emailSent, false, "delivery failure does not undo decision");
    assert.equal((await request(`/api/agents/${target.id}`)).status, 404);
    const mine = await (await request("/api/claims/mine", ownerAuth)).json() as { claims: { id: number; approvalStatus: string; reason: string; profile: { name: string } }[] };
    const rejectedClaim = mine.claims.find(item => item.id === completedData.claimId)!;
    assert.equal(rejectedClaim.approvalStatus, "rejected"); assert.equal(rejectedClaim.reason, "Please revise"); assert.equal(rejectedClaim.profile.name, "Private draft");
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}/resubmit`, ownerAuth, "POST", {})).status, 200);
    assert.equal((await request(`/api/agents/${target.id}`)).status, 404, "resubmission remains private");
    const reviews = await Promise.all([
      request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, adminAuth, "POST", { decision: "approved" }),
      request(`/api/super-admin/profile-claims/${completedData.claimId}/review`, adminAuth, "POST", { decision: "approved" }),
    ]);
    assert.deepEqual(reviews.map(r => r.status).sort(), [200, 409], "only one concurrent review succeeds");
    const approved = await (await request(`/api/agents/${target.id}`)).json() as { name: string; description: string };
    assert.equal(approved.name, "Private draft"); assert.equal(approved.description, "Private setup");
    assert.equal((await request(`/api/claims/mine/${completedData.claimId}`, ownerAuth, "PATCH", { name: "After approval" })).status, 200);
    assert.equal((await (await request(`/api/agents/${target.id}`)).json() as {name:string}).name, "After approval", "owner can edit after approval");

    const agencyToken = await issue("agency", agency.id, agencyAdmin.email);
    const registration = await request("/api/claims/register", undefined, "POST", { token: agencyToken, password, confirmPassword: password });
    assert.equal(registration.status, 200);
    const registered = await registration.json() as { csrfToken: string; claimId: number; claimCompleted: boolean };
    claimIds.push(registered.claimId);
    assert.equal(registered.claimCompleted, true);
    const agencyAuth = { cookie: registration.headers.get("set-cookie")!.split(";")[0], csrf: registered.csrfToken };
    const me = await (await request("/api/auth/me", agencyAuth)).json() as { isAdmin: boolean; agencyId: number | null };
    assert.equal(me.isAdmin, false); assert.equal(me.agencyId, null, "registration does not grant agency administration");
    assert.equal((await request(`/api/agencies/${agency.id}`)).status, 404);
    assert.equal((await request(`/api/agency-agents/${agency.id}`)).status, 404);
    const agencySearch = await (await request(`/api/search/agencies?agencyName=${encodeURIComponent(tag)}`)).json() as { id: number }[];
    assert.ok(!agencySearch.some(item => item.id === agency.id), "public search hides pending agency");
    const networkAgencies = await (await request(`/api/networks/${network.uuid}/agencies`)).json() as { id: number }[];
    assert.ok(!networkAgencies.some(item => item.id === agency.id), "network list hides pending agency");
    const agencyClaims = await (await request(`/api/claims/search?type=agency&q=${encodeURIComponent(tag)}`)).json() as { results: { uuid: string }[] };
    assert.ok(!agencyClaims.results.some(item => item.uuid === agency.uuid));
    assert.equal((await request(`/api/admin/agencies?adminAgentId=${agencyAdmin.id}`)).status, 401);
    assert.equal((await request(`/api/agency-agents`, agencyAuth, "POST", { agencyId: agency.id, agentId: outsider.id, role: "member" })).status, 403);
    assert.equal((await request(`/api/claims/mine/${registered.claimId}`, ownerAuth, "PATCH", { agencyName: "Stolen" })).status, 404);
    assert.equal((await request(`/api/claims/mine/${registered.claimId}`, agencyAuth, "PATCH", { agencyName: "Private agency", agencyDescription: "Draft agency" })).status, 200);
    assert.equal((await db.select().from(agencies).where(eq(agencies.id, agency.id)))[0].agencyName, agency.agencyName);
    const queue = await (await request(`/api/super-admin/profile-claims?status=pending&q=${encodeURIComponent(tag)}`, adminAuth)).json() as {items:{id:number}[]};
    assert.ok(queue.items.some(item => item.id === registered.claimId));
    const decision = await request(`/api/super-admin/profile-claims/${registered.claimId}/review`, adminAuth, "POST", { decision: "approved" });
    assert.equal(decision.status, 200);
    assert.equal((await decision.json() as {emailSent:boolean}).emailSent, false);
    assert.equal((await (await request(`/api/agencies/${agency.id}`)).json() as {agencyName:string}).agencyName, "Private agency");
    const afterNetwork = await (await request(`/api/networks/${network.uuid}/agencies`)).json() as { id: number }[];
    assert.ok(afterNetwork.some(item => item.id === agency.id));
    const approvedMe = await (await request("/api/auth/me", agencyAuth)).json() as { isAdmin: boolean; agencyId: number };
    assert.equal(approvedMe.isAdmin, true); assert.equal(approvedMe.agencyId, agency.id);

    const newAgentToken = await issue("agent", newAgent.id, newAgent.email);
    const newAgentRegistration = await request("/api/claims/register", undefined, "POST", { token: newAgentToken, password, confirmPassword: password });
    assert.equal(newAgentRegistration.status, 200, "new agent account can register");
    const newAgentResult = await newAgentRegistration.json() as { csrfToken: string; claimId: number };
    claimIds.push(newAgentResult.claimId);
    const newAgentAuth = { cookie: newAgentRegistration.headers.get("set-cookie")!.split(";")[0], csrf: newAgentResult.csrfToken };
    assert.equal((await request("/api/auth/me", newAgentAuth)).status, 200);
    assert.equal((await request(`/api/agents/${newAgent.id}`)).status, 404);
    assert.equal((await request(`/api/claims/mine/${newAgentResult.claimId}`, newAgentAuth, "PATCH", { description: "New private agent" })).status, 200);
    assert.equal((await request(`/api/super-admin/profile-claims/${newAgentResult.claimId}/review`, adminAuth, "POST", { decision: "approved" })).status, 200);
    assert.equal((await (await request(`/api/agents/${newAgent.id}`)).json() as {description:string}).description, "New private agent");

    const secondAgencyToken = await issue("agency", secondAgency.id, owner.email);
    const existingAgency = await request("/api/claims/complete", ownerAuth, "POST", { token: secondAgencyToken });
    assert.equal(existingAgency.status, 200, "existing agent account can claim an agency");
    const existingAgencyResult = await existingAgency.json() as { claimId: number };
    claimIds.push(existingAgencyResult.claimId);
    assert.equal((await request(`/api/agencies/${secondAgency.id}`)).status, 404);
    assert.equal((await request(`/api/claims/mine/${existingAgencyResult.claimId}`, ownerAuth, "PATCH", { agencyName: "Existing account draft" })).status, 200);
    assert.equal((await request(`/api/super-admin/profile-claims/${existingAgencyResult.claimId}/review`, adminAuth, "POST", { decision: "approved" })).status, 200);
    assert.equal((await (await request(`/api/agencies/${secondAgency.id}`)).json() as {agencyName:string}).agencyName, "Existing account draft");
    const clientAuth = await login(client.email);
    const clientToken = await issue("agent", clientTarget.id, client.email);
    const clientClaim = await request("/api/claims/complete", clientAuth, "POST", { token: clientToken });
    assert.equal(clientClaim.status, 200, "existing client account can claim an agent profile");
    const clientResult = await clientClaim.json() as { claimId: number };
    claimIds.push(clientResult.claimId);
    assert.equal((await request(`/api/claims/mine/${clientResult.claimId}`, ownerAuth, "PATCH", { name: "Wrong owner" })).status, 404);
    assert.equal((await request(`/api/claims/mine/${clientResult.claimId}`, clientAuth, "PATCH", { name: "Client draft" })).status, 200);
    assert.equal((await request(`/api/agents/${clientTarget.id}`)).status, 404);
    assert.equal((await request(`/api/super-admin/profile-claims/${clientResult.claimId}/review`, adminAuth, "POST", { decision: "approved" })).status, 200);
    assert.equal((await (await request(`/api/agents/${clientTarget.id}`)).json() as {name:string}).name, "Client draft");
    const audited = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.actorId, superAdmin.id));
    assert.ok(audited.some(row => row.action === "profile_claim_approved" && row.createdAt));
    assert.ok(audited.some(row => row.action === "profile_claim_rejected" && row.createdAt));
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (agentIds.length) await db.delete(adminAuditLogs).where(inArray(adminAuditLogs.actorId, agentIds));
    if (agentIds.length) await db.delete(passwordResetTokens).where(and(
      eq(passwordResetTokens.userType, "agent"), inArray(passwordResetTokens.userId, agentIds),
    ));
    if (claimIds.length) await db.delete(profileClaims).where(inArray(profileClaims.id, claimIds));
    if (tokenEmails.length) await db.delete(profileClaimTokens).where(inArray(profileClaimTokens.sentToEmail, tokenEmails));
    if (clientIds.length) await db.delete(clients).where(inArray(clients.id, clientIds));
    if (agentIds.length) await db.delete(agencyAgents).where(inArray(agencyAgents.agentId, agentIds));
    if (agentIds.length) await db.delete(agents).where(inArray(agents.id, agentIds));
    if (agencyIds.length) await db.delete(agencies).where(inArray(agencies.id, agencyIds));
    if (networkIds.length) await db.delete(networks).where(inArray(networks.id, networkIds));
    await pool.end();
  }
});
