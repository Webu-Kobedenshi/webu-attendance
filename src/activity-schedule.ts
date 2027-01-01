// 設計意図:
// - 活動日の正は「年間予定」スプレッドシートだけ。実行のたびに読み、リポジトリには日付を持たない
//   (人が予定表を直せばそのまま反映され、二重管理にならない)
// - 起動元 (schedule / workflow_dispatch) では判定を変えない。Cloudflare Workers の Cron も
//   workflow_dispatch で起動するため、「手動なら判定なし」にすると休みの日にも投稿されてしまう
// - 迷ったら投稿しない: 読めない・形が違う・活動か判断できないときは例外にして実行を失敗させる
//   (@everyone の誤通知は取り消せないが、失敗なら人が気づいて手動で投稿できる)
// - config.ts を import しないので、環境変数なしでテストできる

// 年度が変わって予定表が別ファイルになったら、ここを差し替える
export const SCHEDULE_CSV_URL =
  "https://docs.google.com/spreadsheets/d/1mRXdJOBE7aVyQNBJnMQ4wN7PAPj5Qe5YFj1JFgmanj4/export?format=csv&gid=0";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

// 「活動1（中止）」のように、活動名が残っていても休みになったと読める言葉
// (内容欄の「夏休みやろうぜ」などを拾わないよう、長期休みの「休み」は除く)
const CANCELED =
  /中止|延期|休会|休部|活動.{0,4}(なし|無し|ない|無い|ません)|(?<![夏冬春])休み/;
// We部の活動と読める言葉
const ACTIVITY = /(?<!就職|課外)活動|We\s*部|TD\s*\d|LT会|チーム/i;
// 活動ではないと分かっている、学校の行事・祝日
const SCHOOL_EVENT =
  /デジタルワークス|学園祭|カンファレンス|評価期間|最終日|締切|休講|試験|入学式|卒業式|授業(開始|再開|中断)|[前後]期授業|^[夏冬春]休み$|記念日|誕生日|祝日|休日|(昭和|みどり|こども|海|山|敬老|秋分|春分|文化|スポーツ|成人|勤労感謝)の日/;

export type ActivityDay = { isActivity: boolean; reason: string };

/**
 * 今日、投稿・集計を行うかを決める。予定表から判断できなければ例外を投げる。
 * ignoreSchedule は予定表に無い臨時の活動日に、人が手動実行で明示したときだけ true にする。
 */
export async function checkActivityDay(
  date: string,
  {
    ignoreSchedule = process.env.IGNORE_ACTIVITY_SCHEDULE === "true",
    fetchCsv = fetchScheduleCsv,
  }: { ignoreSchedule?: boolean; fetchCsv?: () => Promise<string> } = {},
): Promise<ActivityDay> {
  if (ignoreSchedule) {
    return { isActivity: true, reason: "手動実行で予定表を無視する指定" };
  }
  return findActivityDay(await fetchCsv(), date);
}

/**
 * 予定表の CSV から、YYYY-MM-DD の日に活動があるかを判定する。
 */
export function findActivityDay(csv: string, date: string): ActivityDay {
  const [header = [], ...rows] = parseCsv(csv);
  const names = header.map((h) => h.normalize("NFKC").trim());
  const column = (match: (name: string) => boolean, label: string) => {
    const index = names.findIndex(match);
    if (index === -1) {
      throw new Error(`予定表に「${label}」の列がありません（共有設定か列の形が変わった可能性）`);
    }
    return index;
  };
  const monthCol = column((n) => n === "月", "月");
  const dayCol = column((n) => n === "日", "日");
  const weekdayCol = column((n) => n === "曜日", "曜日");
  const eventCol = column((n) => /^\d{4}学校行事/.test(n), "(年度)学校行事他");
  const noteCol = column((n) => n === "内容", "内容");

  // 行に年が無いので、見出しの「2026学校行事他」を年度とみなして補う
  const fiscalYear = Number(names[eventCol]!.slice(0, 4));
  const firstDay = `${fiscalYear}-04-01`;
  const lastDay = `${fiscalYear + 1}-03-31`;
  if (date < firstDay || date > lastDay) {
    throw new Error(
      `予定表は ${fiscalYear} 年度のもので、${date} を含みません。新しい年度の予定表に差し替えてください`,
    );
  }

  const entries = rows
    .filter((row) => row[monthCol]?.trim() && row[dayCol]?.trim())
    .map((row) => {
      const month = Number(row[monthCol]);
      const year = month >= 4 ? fiscalYear : fiscalYear + 1;
      const pad = (n: number) => String(n).padStart(2, "0");
      return { date: `${year}-${pad(month)}-${pad(Number(row[dayCol]))}`, row };
    });
  const found = entries.filter((entry) => entry.date === date);

  if (found.length === 0) {
    // 予定表は 3 月の途中で終わる。その後の春休みは「予定なし」、それ以外の欠けは異常とみなす
    const last = entries.map((entry) => entry.date).sort().at(-1) ?? "";
    if (last >= `${fiscalYear + 1}-03-01` && last <= lastDay && date > last) {
      return { isActivity: false, reason: "予定表の最終行より後" };
    }
    throw new Error(`予定表に ${date} の行がありません`);
  }
  if (found.length > 1) throw new Error(`予定表に ${date} の行が複数あります`);

  const row = found[0]!.row;
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  if (row[weekdayCol]?.trim() !== weekday) {
    throw new Error(
      `予定表の ${date} の曜日が「${row[weekdayCol]}」で、実際の「${weekday}」と合いません`,
    );
  }

  return classify(date, row[eventCol] ?? "", row[noteCol] ?? "");
}

function classify(date: string, event: string, note: string): ActivityDay {
  const cells = [event, note]
    .map((cell) => cell.normalize("NFKC").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const label = `「${cells.join(" / ")}」`;

  if (cells.length === 0) return { isActivity: false, reason: "予定が空欄" };
  if (cells.some((cell) => CANCELED.test(cell))) {
    return { isActivity: false, reason: `${label}は活動なし` };
  }
  const hasActivity = cells.some((cell) => ACTIVITY.test(cell));
  const hasSchoolEvent = cells.some((cell) => !ACTIVITY.test(cell) && SCHOOL_EVENT.test(cell));
  if (hasActivity && !hasSchoolEvent) return { isActivity: true, reason: label };
  if (hasSchoolEvent && !hasActivity) {
    return { isActivity: false, reason: `${label}は学校の行事` };
  }
  throw new Error(
    `予定表の ${date} ${label}が We部の活動か判断できません。` +
      "活動日なら学校行事他の列を「活動3」のように、休みなら「活動なし」と書いてください",
  );
}

async function fetchScheduleCsv(): Promise<string> {
  const attempts = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(SCHEDULE_CSV_URL, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === attempts) throw new Error(`予定表を読めません: ${message}`);
      console.warn(`予定表の読み込みに失敗（${attempt}/${attempts}）。再試行します: ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}

// セル内の改行・カンマ・"" を含む CSV を行と列に分ける
function parseCsv(csv: string): string[][] {
  const rows: string[][] = [[]];
  for (const match of csv
    .replace(/^\uFEFF/, "")
    .matchAll(/("(?:[^"]|"")*"|[^",\r\n]*)(,|\r?\n|$)/g)) {
    const [, cell = "", separator = ""] = match;
    rows.at(-1)!.push(cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell);
    if (separator === "") break;
    if (separator !== ",") rows.push([]);
  }
  return rows;
}
