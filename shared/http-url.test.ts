import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { agencyLinkFields, httpUrl, normalizeLegacyAgencyLinks } from "./http-url";

test("agency links allow HTTP and HTTPS, not active or protocol-relative URLs", () => {
  const schema = z.object(agencyLinkFields);
  assert.equal(httpUrl(" HTTPS://example.test "), "https://example.test/");
  assert.equal(httpUrl("http://example.test/a"), "http://example.test/a");
  for (const url of ["javascript:alert(1)", "java\nscript:alert(1)", "data:text/html,hello", "//example.test"]) {
    assert.equal(httpUrl(url), undefined);
    assert.equal(schema.safeParse({ agencyWebsite: url }).success, false);
    assert.equal(schema.safeParse({ agencySocialMedia: { facebook: url } }).success, false);
  }
  assert.equal(schema.safeParse({ agencyWebsite: "", agencySocialMedia: { facebook: "" } }).success, true);
});

test("legacy claim drafts upgrade bare domains and omit unsafe links", () => {
  const draft = normalizeLegacyAgencyLinks({
    agencyWebsite: "example.com",
    agencySocialMedia: { facebook: "facebook.com/example", instagram: "javascript:alert(1)", linkedin: "//example.com" },
  });
  assert.deepEqual(draft, {
    agencyWebsite: "https://example.com",
    agencySocialMedia: { facebook: "https://facebook.com/example" },
  });
  assert.equal(z.object(agencyLinkFields).safeParse(draft).success, true);
});

test("legacy links preserve raw input length and support internationalized domains", () => {
  const longLink = `https://example.com/${"日".repeat(2010)}`;
  assert.ok(httpUrl(longLink)!.length > 2048);
  assert.deepEqual(normalizeLegacyAgencyLinks({
    agencyWebsite: longLink,
    agencySocialMedia: { site: "例え.テスト/会社", unsafe: "javascript:alert(1)" },
  }), { agencyWebsite: longLink, agencySocialMedia: { site: "https://例え.テスト/会社" } });
});
