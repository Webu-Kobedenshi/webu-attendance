import { test } from "node:test";
import assert from "node:assert/strict";
import { checkActivityDay, findActivityDay } from "../src/activity-schedule.js";

// 年間予定の抜粋（実物と同じ形。セル内の改行も含む）
const CSV = [
  "月,日,曜日,2026学校行事他,内容",
  "7,16,木,チーム制作発表会,個人制作夏休みやろうぜ！",
  "9,24,木,,前期評価期間",
  "12,17,木,TD2 成果発表会,",
  '12,21,月,"授業中断、冬休み\n (～1月6日)",',
  "12,24,木,,",
  "12,31,木,,",
  "1,7,木,活動1,",
  "1,14,木,A4 x We部 LT会,",
  "1,21,木,活動2,",
  "1,28,木,最終活動日,",
  "2,4,木,デジタルワークス,",
  "2,11,木,建国記念日,",
  "2,18,木,,",
  "2,25,木,,",
  "3,4,木,,",
  "3,11,木,,",
  "3,18,木,,",
].join("\r\n");

const replaceRow = (from: string, to: string) => {
  assert.ok(CSV.includes(from));
  return CSV.replace(from, to);
};

for (const date of [
  "2026-07-16", "2026-12-17", "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28",
]) {
  test(`${date} は活動日`, () => {
    assert.equal(findActivityDay(CSV, date).isActivity, true);
  });
}

for (const date of [
  "2026-09-24", "2026-12-21", "2026-12-24", "2026-12-31", "2027-02-04", "2027-02-11",
  "2027-02-18", "2027-02-25", "2027-03-04", "2027-03-11", "2027-03-18", "2027-03-25",
]) {
  test(`${date} は活動日ではない`, () => {
    assert.equal(findActivityDay(CSV, date).isActivity, false);
  });
}

test("2 月以降に活動が書き足されたら、どちらの列でも活動日になる", () => {
  for (const row of ["2,18,木,活動3,", "2,18,木,,We部 追いコン", "2,18,木,ＴＤ３-1,"]) {
    assert.equal(findActivityDay(replaceRow("2,18,木,,", row), "2027-02-18").isActivity, true);
  }
});

test("中止・休みと書き足されたら活動日ではない", () => {
  for (const row of ["1,7,木,活動1（中止）,", "1,7,木,活動1,お休み", "1,7,木,活動なし,"]) {
    assert.equal(findActivityDay(replaceRow("1,7,木,活動1,", row), "2027-01-07").isActivity, false);
  }
});

test("活動か判断できない予定は、投稿せず失敗にする", () => {
  for (const row of ["2,18,木,ハッカソン,", "2,18,木,就職活動セミナー,", "2,18,木,天皇誕生日,活動3"]) {
    assert.throws(
      () => findActivityDay(replaceRow("2,18,木,,", row), "2027-02-18"),
      /判断できません/,
    );
  }
});

test("予定表の形が変わったら失敗にする", () => {
  const cases: [string, string, RegExp][] = [
    ["<!DOCTYPE html><html>ログイン</html>", "2027-01-07", /列がありません/],
    ["", "2027-01-07", /列がありません/],
    [CSV.replace("2026学校行事他", "行事"), "2027-01-07", /列がありません/],
    [CSV.split("\r\n")[0]!, "2027-01-07", /行がありません/],
    [CSV.slice(0, CSV.indexOf("1,7,木")), "2027-01-07", /行がありません/],
    [replaceRow("1,7,木,活動1,\r\n", ""), "2027-01-07", /行がありません/],
    [replaceRow("1,14,木", "1,7,木"), "2027-01-07", /複数/],
    [replaceRow("1,7,木", "1,7,金"), "2027-01-07", /曜日/],
    [CSV, "2027-04-15", /年度/], // 年度が変わったのに予定表が古いまま
  ];
  for (const [csv, date, message] of cases) {
    assert.throws(() => findActivityDay(csv, date), message);
  }
});

test("起動元が schedule でも workflow_dispatch でも、予定表で判定する", async () => {
  const original = process.env.GITHUB_EVENT_NAME;
  try {
    for (const event of ["schedule", "workflow_dispatch"]) {
      process.env.GITHUB_EVENT_NAME = event;
      const check = async (date: string) =>
        (await checkActivityDay(date, { fetchCsv: async () => CSV })).isActivity;
      assert.equal(await check("2026-12-31"), false);
      assert.equal(await check("2027-01-07"), true);
    }
  } finally {
    if (original === undefined) delete process.env.GITHUB_EVENT_NAME;
    else process.env.GITHUB_EVENT_NAME = original;
  }
});

test("予定表を読めなければ失敗し、明示の指定があるときだけ読まずに実行する", async () => {
  const fetchCsv = async (): Promise<string> => {
    throw new Error("HTTP 500");
  };
  await assert.rejects(checkActivityDay("2027-01-07", { fetchCsv }), /HTTP 500/);
  assert.equal(
    (await checkActivityDay("2027-01-05", { ignoreSchedule: true, fetchCsv })).isActivity,
    true,
  );
});
