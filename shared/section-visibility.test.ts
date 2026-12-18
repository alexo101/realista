import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SECTION_VISIBILITY,
  SECTION_KEYS,
  firstVisibleSection,
  isSectionRouteVisible,
  normalizeStoredSectionVisibility,
  resolveSectionVisibility,
  sectionVisibilityPatchSchema,
} from "./section-visibility";

describe("section visibility", () => {
  it("defaults every section to ON", () => {
    assert.deepEqual(resolveSectionVisibility({}, null), DEFAULT_SECTION_VISIBILITY);
    for (const key of SECTION_KEYS) {
      assert.equal(DEFAULT_SECTION_VISIBILITY[key], true);
    }
  });

  it("requires both agency and agent to allow a section", () => {
    const resolved = resolveSectionVisibility(
      { calendar: false, messages: true },
      { messages: false, reviews: true },
    );
    assert.equal(resolved.calendar, false);
    assert.equal(resolved.messages, false);
    assert.equal(resolved.reviews, true);
    assert.equal(resolved.clients, true);
  });

  it("ignores unknown keys and non-boolean values", () => {
    assert.deepEqual(normalizeStoredSectionVisibility({ calendar: "no", foo: false, clients: false }), {
      clients: false,
    });
    assert.deepEqual(normalizeStoredSectionVisibility([false]), {});
  });

  it("validates PATCH bodies", () => {
    assert.equal(sectionVisibilityPatchSchema.safeParse({ calendar: false }).success, true);
    assert.equal(sectionVisibilityPatchSchema.safeParse({}).success, false);
    assert.equal(sectionVisibilityPatchSchema.safeParse({ unknown: true }).success, false);
    assert.equal(sectionVisibilityPatchSchema.safeParse({ calendar: false, unknown: true }).success, false);
    assert.equal(sectionVisibilityPatchSchema.safeParse({ calendar: "off" }).success, false);
  });

  it("picks the first visible landing section", () => {
    assert.equal(firstVisibleSection(DEFAULT_SECTION_VISIBILITY), "calendario");
    const noCrm = resolveSectionVisibility({ calendar: false, tasks: false, clients: false, messages: false }, {});
    assert.equal(firstVisibleSection(noCrm), "propiedades");
    assert.equal(firstVisibleSection(resolveSectionVisibility({ calendar: false }, {})), "tareas");
    assert.equal(isSectionRouteVisible("perfil-agente", noCrm), true);
    assert.equal(isSectionRouteVisible("clientes", noCrm), false);
  });
});
