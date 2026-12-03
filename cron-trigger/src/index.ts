// 設計意図:
// - Cron Trigger で起動し、GitHub API の workflow_dispatch を叩くだけの Worker
// - 投稿・集計の中身は GitHub Actions 側にあり、二重起動しても冪等 (activity_log で判定) なので、
//   ここは「時刻どおりに起動を頼む」ことだけを担う
// - 失敗したら console.error を残し、1 回だけリトライする。それでも失敗したら throw して
//   Cloudflare の Cron イベント履歴に失敗として残す (GitHub の schedule が保険として後から動く)

interface Env {
  GITHUB_TOKEN: string;
}

const REPO = "Webu-Kobedenshi/webu-attendance";
const REF = "main";
const RETRY_DELAY_MS = 5_000;

// wrangler.toml の triggers.crons と 1 対 1 で対応させる (キーは normalizeCron 後の形)
const JOBS: Record<string, string> = {
  "43 23 * * WED": "post-poll.yml", // 木曜 08:43 JST
  "13 8 * * THU": "collect-poll.yaml", // 木曜 17:13 JST
};

// 大文字小文字や空白の違いで取りこぼさないよう、比較前にそろえる
function normalizeCron(cron: string): string {
  return cron.trim().replace(/\s+/g, " ").toUpperCase();
}

async function dispatchWorkflow(
  workflowFile: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `https://api.github.com/repos/${REPO}/actions/workflows/${workflowFile}/dispatches`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "webu-attendance-cron",
    },
    body: JSON.stringify({ ref: REF }),
  });
  // 成功は 204 No Content
  if (res.status !== 204) {
    const body = (await res.text()).slice(0, 500);
    throw new Error(`dispatch ${workflowFile} failed: HTTP ${res.status} ${body}`);
  }
}

async function dispatchWithRetry(workflowFile: string, token: string): Promise<void> {
  try {
    await dispatchWorkflow(workflowFile, token);
  } catch (err) {
    console.error(`1 回目の dispatch に失敗。${RETRY_DELAY_MS}ms 後にリトライ:`, err);
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    try {
      await dispatchWorkflow(workflowFile, token);
    } catch (retryErr) {
      console.error("リトライも失敗:", retryErr);
      throw retryErr;
    }
  }
  console.log(`dispatch 成功: ${workflowFile} (ref=${REF})`);
}

export default {
  async scheduled(controller: { cron: string }, env: Env): Promise<void> {
    const workflowFile = JOBS[normalizeCron(controller.cron)];
    if (!workflowFile) {
      // wrangler.toml と JOBS がずれている。黙って何もしないと気づけないので失敗にする
      console.error(`対応する workflow がない cron: ${controller.cron}`);
      throw new Error(`unknown cron: ${controller.cron}`);
    }
    if (!env.GITHUB_TOKEN) {
      console.error("GITHUB_TOKEN が未設定 (wrangler secret put GITHUB_TOKEN)");
      throw new Error("GITHUB_TOKEN is not set");
    }
    await dispatchWithRetry(workflowFile, env.GITHUB_TOKEN);
  },
};
