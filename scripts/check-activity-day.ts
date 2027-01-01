// 設計意図:
// - 予定表を直したあとに「その日は投稿されるか」を確かめる空実行
// - 予定表を読むだけで、Discord にも集計シートにも触れない（鍵も要らない）
// 使い方: npm run check-activity-day -- 2027-01-07 2027-01-14 （省略時は今日）

import { checkActivityDay } from "../src/activity-schedule.js";
import { todayJST } from "../src/date.js";

async function main() {
  const args = process.argv.slice(2);
  for (const date of args.length > 0 ? args : [todayJST()]) {
    try {
      const { isActivity, reason } = await checkActivityDay(date, { ignoreSchedule: false });
      console.log(`${date} ${isActivity ? "出す" : "出さない"}: ${reason}`);
    } catch (err) {
      console.error(`${date} 失敗: ${err instanceof Error ? err.message : err}`);
      process.exitCode = 1;
    }
  }
}

main();
