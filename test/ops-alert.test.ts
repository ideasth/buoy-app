import { describe, it, expect } from "vitest";
import { parseOpsAlert } from "../server/ontime/notify";

describe("parseOpsAlert", () => {
  it("accepts a title and message, defaulting priority to 4", () => {
    const r = parseOpsAlert({ title: "Buoy backup failed", message: "rclone copyto failed" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.msg.priority).toBe(4);
      expect(r.msg.tags).toEqual(["warning"]);
    }
  });
  it("rejects missing title or message", () => {
    expect(parseOpsAlert({ message: "x" }).ok).toBe(false);
    expect(parseOpsAlert({ title: "x" }).ok).toBe(false);
    expect(parseOpsAlert(null).ok).toBe(false);
  });
  it("clamps priority and truncates long text", () => {
    const r = parseOpsAlert({ title: "t".repeat(300), message: "m".repeat(5000), priority: 99 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.msg.priority).toBe(5);
      expect(r.msg.title.length).toBe(120);
      expect(r.msg.message.length).toBe(1000);
    }
  });
});
