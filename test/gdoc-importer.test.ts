import { describe, expect, it } from "vitest";
import type { Principal } from "../src/lib/auth";
import { ingestBatch } from "../src/services/posts";
import { ACME_POLICY } from "./fixtures";
import { MemoryStore } from "./memory-store";

interface NodeCp {
  execFileSync(cmd: string, args: string[], opts: { cwd: string; encoding: string }): string;
}
interface NodeFs {
  mkdtempSync(prefix: string): string;
  writeFileSync(p: string, data: string, enc: string): void;
  readFileSync(p: string, enc: string): string;
  rmSync(p: string, opts: { recursive: boolean; force: boolean }): void;
}
interface NodePath {
  join(...parts: string[]): string;
}
interface NodeOs {
  tmpdir(): string;
}

const AGENT: Principal = { kind: "agent" };
const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname.replace(/\/$/, ""));

async function nodeMod<T>(spec: string): Promise<T> {
  return (await import(spec)) as T;
}

describe("PR Google Doc importer (scripts/import_gdoc.py)", () => {
  it("passes the full Python unittest suite (de-noising, EXIF gate, P0 blocks, Maker-only push)", async () => {
    const cp = await nodeMod<NodeCp>("node:child_process");
    const out = cp.execFileSync("python3", ["test/test_import_gdoc.py", "-v"], {
      cwd: ROOT,
      encoding: "utf-8",
    });
    expect(out).toBeDefined();
  });

  it("compiles pr-batch-template.md into a zero-P0/zero-P1 DRAFT batch accepted cleanly by ingestBatch()", async () => {
    const [cp, fs, os, path] = await Promise.all([
      nodeMod<NodeCp>("node:child_process"),
      nodeMod<NodeFs>("node:fs"),
      nodeMod<NodeOs>("node:os"),
      nodeMod<NodePath>("node:path"),
    ]);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-gdoc-ts-"));
    try {
      const policyFile = path.join(tmpDir, "policy.json");
      const outJson = path.join(tmpDir, "batch.json");
      const mediaWorkDir = path.join(tmpDir, "media");
      fs.writeFileSync(policyFile, JSON.stringify({ threads: ACME_POLICY }), "utf-8");

      const stdout = cp.execFileSync(
        "python3",
        [
          "scripts/import_gdoc.py",
          "--input",
          "docs/templates/pr-batch-template.md",
          "--policy",
          policyFile,
          "--work-dir",
          mediaWorkDir,
          "--dry-run",
          "--out-json",
          outJson,
        ],
        { cwd: ROOT, encoding: "utf-8" },
      );

      const summary = JSON.parse(stdout) as { ok: boolean; p0: number; p1: number; media_scrubbed: string[] };
      expect(summary.ok).toBe(true);
      expect(summary.p0).toBe(0);
      expect(summary.p1).toBe(0);
      expect(summary.media_scrubbed.length).toBe(1);

      const batchPayload = JSON.parse(fs.readFileSync(outJson, "utf-8")) as {
        batch_id: string;
        policy: typeof ACME_POLICY;
        posts: Array<{ segments: Array<{ media?: Array<{ sha256: string; ext: string }> }> }>;
      };
      const uploadedShas = new Set(summary.media_scrubbed);

      const store = new MemoryStore();
      const res = await ingestBatch(
        {
          store,
          now: () => new Date("2026-12-13T12:00:00.000Z"),
          mediaExists: async (m) => uploadedShas.has(`${m.sha256}.${m.ext}`),
        },
        AGENT,
        batchPayload,
      );

      expect(res.policy.brand_id).toBe("acme");
      expect(res.results).toHaveLength(2);
      for (const r of res.results) {
        expect(r.status).toBe("created");
        expect(r.lint).toEqual([]);
        const saved = await store.getPost(r.post_id);
        expect(saved?.status).toBe("DRAFT");
      }
      expect(res.results[0]?.candidate_group).toBe("fx-audit-v1");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
