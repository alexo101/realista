import assert from "node:assert/strict";
import test from "node:test";
import { documentTypeFor } from "./property-documents";

test("property documents need an allowed MIME type and matching signature", () => {
  assert.equal(documentTypeFor(Buffer.from("%PDF-1.7"), "application/pdf"), "pdf");
  assert.equal(documentTypeFor(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"), "png");
  assert.equal(documentTypeFor(Buffer.from([255, 216, 255]), "image/jpeg"), "jpg");
  assert.equal(documentTypeFor(Buffer.from("<html>"), "application/pdf"), undefined);
  assert.equal(documentTypeFor(Buffer.from("%PDF-1.7"), "image/svg+xml"), undefined);
});
