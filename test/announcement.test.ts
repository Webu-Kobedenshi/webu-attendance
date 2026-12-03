import { test } from "node:test";
import assert from "node:assert/strict";
import {
  announceActivityDay,
  buildAnnouncementMessage,
  type AnnouncementMessage,
} from "../src/announcement.js";

test("定型文と @everyone を通知する allowed_mentions を組み立てる", () => {
  assert.deepEqual(buildAnnouncementMessage("Optim"), {
    content:
      "@everyone\n本日、活動日です！\n\n活動場所はOptimになります！\nよろしくお願いします🙇",
    allowed_mentions: { parse: ["everyone"] },
  });
});

function fakeDeps(overrides: Partial<Parameters<typeof announceActivityDay>[0]> = {}) {
  const posted: { channelId: string; message: AnnouncementMessage }[] = [];
  const recorded: string[] = [];
  const deps = {
    channelId: "123",
    place: "Optim",
    postedMessageId: "",
    post: async (channelId: string, message: AnnouncementMessage) => {
      posted.push({ channelId, message });
      return "msg-1";
    },
    record: async (messageId: string) => {
      recorded.push(messageId);
    },
    ...overrides,
  };
  return { deps, posted, recorded };
}

test("お知らせチャンネルへ投稿し message_id を記録する", async () => {
  const { deps, posted, recorded } = fakeDeps({ place: "体育館" });
  const result = await announceActivityDay(deps);
  assert.deepEqual(result, { status: "posted", messageId: "msg-1" });
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.channelId, "123");
  assert.match(posted[0]!.message.content, /活動場所は体育館になります！/);
  assert.deepEqual(recorded, ["msg-1"]);
});

test("チャンネル ID が未設定ならスキップする", async () => {
  const { deps, posted } = fakeDeps({ channelId: undefined });
  assert.deepEqual(await announceActivityDay(deps), { status: "skipped-no-channel" });
  assert.equal(posted.length, 0);
});

test("同じ日に投稿済みなら 2 回目は投稿しない", async () => {
  const { deps, posted, recorded } = fakeDeps({ postedMessageId: "msg-0" });
  assert.deepEqual(await announceActivityDay(deps), {
    status: "skipped-already-posted",
    messageId: "msg-0",
  });
  assert.equal(posted.length, 0);
  assert.equal(recorded.length, 0);
});

test("投稿に失敗しても例外を投げず failed を返す", async () => {
  const { deps, recorded } = fakeDeps({
    post: async () => {
      throw new Error("403 Missing Permissions");
    },
  });
  const result = await announceActivityDay(deps);
  assert.equal(result.status, "failed");
  assert.equal(result.status === "failed" && result.error.message, "403 Missing Permissions");
  assert.equal(recorded.length, 0);
});
