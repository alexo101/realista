import assert from "node:assert/strict";
import test from "node:test";
import type OpenAI from "openai";
import { createPropertyContentCheck, screenPropertyContent } from "./property-content-screening";

const image = { data: Buffer.from("image"), mimeType: "image/png" as const };

test("checks the text and every image, recording the flagged items", async () => {
  let call = 0;
  const result = await screenPropertyContent(
    { title: "Flat", description: "Bright", images: [image, image, image] },
    async () => [false, false, true, false][call++],
  );
  assert.equal(call, 4);
  assert.deepEqual(result, { flagged: true, flaggedItems: ["image:2"] });
});

test("an unavailable scanner fails the entire check", async () => {
  await assert.rejects(
    screenPropertyContent({ title: "Flat", description: "", images: [image] }, async (input) => {
      if (input.kind === "image") throw new Error("unavailable");
      return false;
    }),
    /unavailable/,
  );
});

test("empty images cannot be treated as clean", async () => {
  await assert.rejects(
    screenPropertyContent({ title: "Flat", description: "", images: [{ ...image, data: Buffer.alloc(0) }] }, async () => false),
    /invalid image size/,
  );
});

test("the model adapter rejects malformed, refused and incomplete responses", async () => {
  for (const choice of [
    { finish_reason: "stop", message: { content: "not JSON", refusal: null } },
    { finish_reason: "stop", message: { content: '{"flagged":"false"}', refusal: null } },
    { finish_reason: "stop", message: { content: null, refusal: "refused" } },
    { finish_reason: "length", message: { content: '{"flagged":false}', refusal: null } },
  ]) {
    const client = { chat: { completions: { create: async () => ({ choices: [choice] }) } } } as unknown as OpenAI;
    await assert.rejects(createPropertyContentCheck(client)({ kind: "text", title: "Flat", description: "" }));
  }
});

test("the model adapter returns a valid boolean decision", async () => {
  const client = {
    chat: { completions: { create: async () => ({
      choices: [{ finish_reason: "stop", message: { content: '{"flagged":true}', refusal: null } }],
    }) } },
  } as unknown as OpenAI;
  assert.equal(await createPropertyContentCheck(client)({ kind: "image", image }), true);
});
