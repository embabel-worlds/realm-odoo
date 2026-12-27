import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { paths } = JSON.parse(readFileSync("apis/odoo-json2.json", "utf8"));

describe("the write operations", () => {
  it("take no kind of note, so every note is the internal one Odoo makes by itself", () => {
    const { schema } = paths["/json/2/res.partner/message_post"].post.requestBody.content["application/json"];
    expect(Object.keys(schema.properties)).toEqual(["ids", "body", "message_type"]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["ids", "body", "message_type"]);
  });
});
