// 設計意図:
// - raw_log と members を入力に、dashboard の2次元配列を返す純粋関数
// - 実際のシート操作はしない（呼び出し側で sheets.ts の関数を呼ぶ）
// - これにより「ロジックのテスト」と「シート操作のテスト」を分離できる

import type { Member, RawLogRow } from "./sheets.js";

const LEGEND = "○=出席(過去分) 遅=遅刻 ×=欠席 就=就活 △=未回答";

/**
 * メンバーの並び順を決めるグループを取り出す
 *
 * 設計意図:
 * - 「team1/team2/team3」という運用ルールに合わせて /^team/i で拾い、最優先で並べる
 * - team を持たない人は先頭のロール名(AIジャンキー、運営など)でまとめる。
 *   これがないと別ロールの人が名前順で混ざって読みにくい
 * - ロール未付与の人は最後に集める
 * - 命名規則を変える時はここの正規表現だけ修正すればよい
 */
function groupKey(roles: string[]): { rank: number; name: string } {
  const team = roles.find((r) => /^team/i.test(r));
  if (team) return { rank: 0, name: team };
  // roles は sync-members でソート済みなので先頭が安定して決まる
  if (roles[0]) return { rank: 1, name: roles[0] };
  return { rank: 2, name: "" };
}

/**
 * 出欠ステータスを記号に変換
 */
function attendanceSymbol(status: string | undefined): string {
  switch (status) {
    case "出席":
      return "○";
    case "遅刻":
      return "遅";
    case "欠席":
      return "×";
    case "就活":
      return "就";
    case "未回答":
      return "△";
    default:
      return ""; // 記録なし（メンバー未参加の活動日など）
  }
}

/**
 * dashboard の2次元配列を生成する
 *
 * 出力形式:
 *   [0]: ヘッダー行 [凡例, "表示名", "ロール", 日付1, 日付2, ...]
 *   [1..]: メンバーごとの行 ["", 表示名, ロール, ○/×/△/空, ...]
 *
 * 並び順:
 *   - 列の日付: 古い順（左→右）
 *   - 行のメンバー: ロール → 表示名 のアルファベット順
 *
 * @param rawLog raw_log の全レコード
 * @param members active メンバー一覧
 */
export function buildDashboard(
  rawLog: RawLogRow[],
  members: Member[],
): string[][] {
  // [1] 出現する活動日を集めてソート（古い順）
  const dateSet = new Set<string>();
  for (const row of rawLog) {
    if (row.date) dateSet.add(row.date);
  }
  const dates = Array.from(dateSet).sort(); // YYYY-MM-DD は文字列ソートで日付順になる

  // [2] (discordId, date) → attendance のマップを作る
  const attendanceMap = new Map<string, string>();
  for (const row of rawLog) {
    const key = `${row.discordId}__${row.date}`;
    attendanceMap.set(key, row.attendance);
  }

  // [3] discordId → 最新の global_name のマップを作る
  // 各メンバーについて、最新の recordedAt を持つレコードの global_name を採用
  const latestNameMap = new Map<string, { name: string; recordedAt: string }>();
  for (const row of rawLog) {
    if (!row.discordId || !row.globalName) continue;
    const existing = latestNameMap.get(row.discordId);
    if (!existing || row.recordedAt > existing.recordedAt) {
      latestNameMap.set(row.discordId, {
        name: row.globalName,
        recordedAt: row.recordedAt,
      });
    }
  }

  // [4] メンバーをソート（team → その他のロール → ロールなし、各グループ内は表示名）
  //
  // - team1 < team2 < team3 のように Unicode 順で期待通り並ぶ
  // - グループの決め方は groupKey() を参照
  //
  // 表示名は raw_log の最新があればそれを使い、なければ members の displayName
  const sortedMembers = [...members].sort((a, b) => {
    const groupA = groupKey(a.roles);
    const groupB = groupKey(b.roles);
    if (groupA.rank !== groupB.rank) return groupA.rank - groupB.rank;
    if (groupA.name !== groupB.name) {
      return groupA.name.localeCompare(groupB.name, "ja");
    }
    const nameA = latestNameMap.get(a.discordId)?.name ?? a.displayName;
    const nameB = latestNameMap.get(b.discordId)?.name ?? b.displayName;
    return nameA.localeCompare(nameB, "ja");
  });

  // [5] ヘッダー行を組み立て
  const header = [LEGEND, "表示名", "ロール", ...dates];

  // [6] メンバー行を組み立て
  const memberRows = sortedMembers.map((member) => {
    const displayName = latestNameMap.get(member.discordId)?.name ?? member.displayName;
    const cells = dates.map((date) => {
      const key = `${member.discordId}__${date}`;
      return attendanceSymbol(attendanceMap.get(key));
    });
    return ["", displayName, member.roles.join(", "), ...cells];
  });

  return [header, ...memberRows];
}
