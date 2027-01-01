// 設計意図:
// - workflow A のエントリポイント
// - 冪等性: 同日に既に Poll 投稿済みなら Poll はスキップ（お知らせが未投稿ならお知らせだけ投稿する）
// - お知らせは Poll の後に投稿し、失敗しても Poll の投稿・記録は済んでいる状態にする
// - お知らせの出欠リンクは、今投稿した Poll か activity_log 記録済みの Poll を指す
// - 失敗時はログに残してプロセスを 1 で終了（GitHub Actions が失敗を検知できる）

import { postAttendancePoll, postChannelMessage } from "../src/discord.js";
import {
  findActivityLogByDate,
  appendActivityLog,
  markActivityLogAnnounced,
} from "../src/sheets.js";
import { todayJST, nowJSTISO } from "../src/date.js";
import { checkActivityDay } from "../src/activity-schedule.js";
import { announceActivityDay, buildPollMessageLink } from "../src/announcement.js";
import { config } from "../src/config.js";

async function main() {
  const today = todayJST();

  // 予定表を読めない・判断できないときは例外になり、何も出さずに失敗で終わる
  const activityDay = await checkActivityDay(today);
  if (!activityDay.isActivity) {
    console.log(`[${today}] 活動日ではないため投稿をスキップ: ${activityDay.reason}`);
    return;
  }
  console.log(`[${today}] 活動日: ${activityDay.reason}`);

  console.log(`[${today}] Poll 投稿処理を開始`);

  // 冪等性チェック: 同日に既に投稿済みなら Poll は投稿しない
  const existing = await findActivityLogByDate(today);
  let pollMessageId: string | undefined;
  if (existing) {
    pollMessageId = existing.messageId;
    console.log(
      `既に投稿済みのためスキップ: message_id=${existing.messageId}, status=${existing.status}`,
    );
  } else {
    // Poll を投稿
    const question = `【${today}】本日の出欠を回答してください`;
    const messageId = await postAttendancePoll(question);
    pollMessageId = messageId;
    console.log(`Poll 投稿成功: message_id=${messageId}`);

    // activity_log に記録
    await appendActivityLog({
      date: today,
      messageId,
      postedAt: nowJSTISO(),
    });
    console.log(`activity_log に記録完了`);
  }

  await announce(today, existing?.announcementMessageId ?? "", pollMessageId);
}

async function announce(
  today: string,
  postedMessageId: string,
  pollMessageId: string | undefined,
) {
  const pollLink = buildPollMessageLink({
    guildId: config.discord.optionalGuildId,
    channelId: config.discord.channelId,
    messageId: pollMessageId,
  });
  const result = await announceActivityDay({
    channelId: config.discord.announceChannelId,
    place: config.activityPlace,
    pollLink,
    postedMessageId,
    post: postChannelMessage,
    record: (messageId) => markActivityLogAnnounced({ date: today, messageId }),
  });

  switch (result.status) {
    case "skipped-no-channel":
      console.log("DISCORD_ANNOUNCE_CHANNEL_ID が未設定のため、お知らせをスキップ");
      break;
    case "skipped-already-posted":
      console.log(`お知らせは投稿済みのためスキップ: message_id=${result.messageId}`);
      break;
    case "posted":
      console.log(
        `お知らせ投稿成功: message_id=${result.messageId}` +
          (pollLink ? "" : " (ギルド ID か Poll の message_id が無いため出欠リンクは省略)"),
      );
      break;
    case "failed":
      // Poll は投稿済みなので処理は止めず、失敗だけ Actions に伝える
      console.error("❌ お知らせの投稿に失敗:", result.error.message);
      process.exitCode = 1;
      break;
  }
}

main().catch((err) => {
  console.error("❌ エラー:", err.message);
  process.exit(1);
});
