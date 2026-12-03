// 設計意図:
// - 活動日のお知らせ (定型文) を組み立てて投稿する流れを、Discord / Sheets から切り離して置く
//   (config.ts を import しないので、環境変数なしでテストできる)
// - お知らせは Poll の「おまけ」: 失敗しても例外を外へ投げず結果で返し、Poll の処理を止めない
// - 冪等性: activity_log に記録済みの message_id があれば投稿しない
// - Poll へのリンクは「あれば足す」扱い: ギルド ID や Poll の message_id が欠けたら
//   リンク行だけ省き、お知らせ自体は止めない (リンクのために通知が消えるほうが困るため)

export const DEFAULT_ACTIVITY_PLACE = "Optim";

export type AnnouncementMessage = {
  content: string;
  allowed_mentions: { parse: ["everyone"] };
};

/**
 * Poll メッセージへのリンクを組み立てる。どれか 1 つでも欠けていれば undefined。
 */
export function buildPollMessageLink(ids: {
  guildId: string | undefined;
  channelId: string | undefined;
  messageId: string | undefined;
}): string | undefined {
  if (!ids.guildId || !ids.channelId || !ids.messageId) return undefined;
  return `https://discord.com/channels/${ids.guildId}/${ids.channelId}/${ids.messageId}`;
}

/**
 * お知らせの本文を組み立てる。pollLink があれば最後に出欠リンクの 1 行を足す。
 * allowed_mentions を明示しないと bot の @everyone は通知されない場合があるため、everyone だけ許可する。
 */
export function buildAnnouncementMessage(
  place: string,
  pollLink?: string,
): AnnouncementMessage {
  const lines = [
    "@everyone",
    "本日、活動日です！",
    "",
    `活動場所は${place}になります！`,
    "よろしくお願いします🙇",
  ];
  if (pollLink) lines.push(`出欠はこちら → ${pollLink}`);
  return {
    content: lines.join("\n"),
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
  /** Poll へのリンク (取れなければ undefined で、リンク行を省く) */
  pollLink?: string;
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
      buildAnnouncementMessage(deps.place, deps.pollLink),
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
