// 設計意図:
// - 活動日のお知らせ (定型文) を組み立てて投稿する流れを、Discord / Sheets から切り離して置く
//   (config.ts を import しないので、環境変数なしでテストできる)
// - お知らせは Poll の「おまけ」: 失敗しても例外を外へ投げず結果で返し、Poll の処理を止めない
// - 冪等性: activity_log に記録済みの message_id があれば投稿しない

export const DEFAULT_ACTIVITY_PLACE = "Optim";

export type AnnouncementMessage = {
  content: string;
  allowed_mentions: { parse: ["everyone"] };
};

/**
 * お知らせの本文を組み立てる。
 * allowed_mentions を明示しないと bot の @everyone は通知されない場合があるため、everyone だけ許可する。
 */
export function buildAnnouncementMessage(place: string): AnnouncementMessage {
  return {
    content: [
      "@everyone",
      "本日、活動日です！",
      "",
      `活動場所は${place}になります！`,
      "よろしくお願いします🙇",
    ].join("\n"),
    allowed_mentions: { parse: ["everyone"] },
  };
}

export type AnnounceResult =
  | { status: "skipped-no-channel" }
  | { status: "skipped-already-posted"; messageId: string }
  | { status: "posted"; messageId: string }
  | { status: "failed"; error: Error };

export async function announceActivityDay(deps: {
  channelId: string | undefined;
  place: string;
  /** activity_log に記録済みのお知らせ message_id (未投稿なら空文字) */
  postedMessageId: string;
  post: (channelId: string, message: AnnouncementMessage) => Promise<string>;
  record: (messageId: string) => Promise<void>;
}): Promise<AnnounceResult> {
  if (!deps.channelId) return { status: "skipped-no-channel" };
  if (deps.postedMessageId) {
    return { status: "skipped-already-posted", messageId: deps.postedMessageId };
  }

  try {
    const messageId = await deps.post(
      deps.channelId,
      buildAnnouncementMessage(deps.place),
    );
    await deps.record(messageId);
    return { status: "posted", messageId };
  } catch (err) {
    return {
      status: "failed",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
}
