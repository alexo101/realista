import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { superAdminTranslations } from "../client/src/i18n/super-admin-translations";

describe("access management translations", () => {
  const keys = [
    "superAdmin.tabs.accessManagement",
    "superAdmin.users.title",
    "superAdmin.users.searchPlaceholder",
    "superAdmin.users.roleFilterPlaceholder",
    "superAdmin.users.statusFilterPlaceholder",
    "superAdmin.toasts.provisioned",
    "superAdmin.toasts.provisionedEmailFailed",
    "superAdmin.toasts.provisionFailed",
    "superAdmin.toasts.welcomeResent",
    "superAdmin.toasts.welcomeFailed",
    "superAdmin.provisioning.title",
    "superAdmin.provisioning.description",
    "superAdmin.provisioning.kind",
    "superAdmin.provisioning.language",
    "superAdmin.provisioning.emailSent",
    "superAdmin.provisioning.agency",
    "superAdmin.provisioning.agent",
    "superAdmin.provisioning.network",
    "superAdmin.provisioning.email",
    "superAdmin.provisioning.name",
    "superAdmin.provisioning.surname",
    "superAdmin.provisioning.agencyName",
    "superAdmin.provisioning.networkName",
    "superAdmin.provisioning.city",
    "superAdmin.provisioning.submit",
    "superAdmin.provisioning.lastCreated",
    "superAdmin.provisioning.resend",
  ];

  it("provides all account-management labels in every supported language", () => {
    for (const [language, translations] of Object.entries(superAdminTranslations)) {
      for (const key of keys) {
        assert.ok(translations[key]?.trim(), `Missing ${key} in ${language}`);
      }
    }
  });

  it("describes free account creation without a paid tier", () => {
    for (const [language, translations] of Object.entries(superAdminTranslations)) {
      assert.doesNotMatch(
        translations["superAdmin.provisioning.description"],
        /\b(tier|plan|forfait|offre|piano|fatturazione|facturaci[oó]n)\b/i,
        language,
      );
    }
  });
});
