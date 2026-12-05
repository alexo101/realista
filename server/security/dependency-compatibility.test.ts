import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import nodemailer from "nodemailer";
import pptxgen from "pptxgenjs";
import { Storage, TransferManager } from "@google-cloud/storage";

const require = createRequire(import.meta.url);

test("updated mailer composes mail without contacting an SMTP server", async () => {
  const transport = nodemailer.createTransport({ jsonTransport: true });
  const result = await transport.sendMail({
    from: "sender@example.com",
    to: "recipient@example.com",
    subject: "Compatibility check",
    text: "Test message",
  });
  const message = JSON.parse(result.message);
  assert.equal(message.to[0].address, "recipient@example.com");
  assert.equal(message.subject, "Compatibility check");
  transport.close();
});

test("cloud storage transfer manager works with its updated XML dependency", () => {
  // Resolve from the consumer so this also checks nested installations.
  const storageRequire = createRequire(require.resolve("@google-cloud/storage"));
  const { XMLParser, XMLBuilder } = storageRequire("fast-xml-parser");
  const xml = new XMLBuilder({ arrayNodeName: "Part" }).build([
    { PartNumber: 1, ETag: "test-etag" },
  ]);
  const parsed = new XMLParser().parse(xml);
  assert.equal(parsed.Part.PartNumber, 1);
  assert.equal(parsed.Part.ETag, "test-etag");
  const storage = new Storage({ projectId: "offline-compatibility-test" });
  assert.ok(new TransferManager(storage.bucket("offline-test")));
});

test("PowerPoint generation works with the patched image-size override", async () => {
  const pptxRequire = createRequire(require.resolve("pptxgenjs"));
  const { imageSize } = pptxRequire("image-size");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const size = imageSize(png);
  assert.equal(size.width, 1);
  assert.equal(size.height, 1);
  const deck = new pptxgen();
  deck.addSlide().addImage({
    data: `image/png;base64,${png.toString("base64")}`,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
  });
  const output = await deck.write({ outputType: "nodebuffer" });
  assert.ok(Buffer.isBuffer(output));
  assert.equal(output.subarray(0, 2).toString(), "PK");
});
