#!/usr/bin/env node
/* =========================================================
 * fetch-steam.mjs — 拉取你的 Steam 游戏库，生成 steam-library.json
 *
 * 用法（项目根目录执行，PowerShell）：
 *   $env:STEAM_API_KEY = "你的 Steam Web API Key"
 *   node scripts/fetch-steam.mjs --steamid 76561198000000000
 *
 *   node scripts/fetch-steam.mjs --vanity 你的自定义网址        # 解析自定义 URL
 *   node scripts/fetch-steam.mjs --steamid 7656... --meta      # 附带商店简介/年份/类型
 *   node scripts/fetch-steam.mjs --steamid 7656... --out data/steam-library.json
 *
 * API Key 从环境变量 STEAM_API_KEY 读取，脚本不会把 Key 写进任何输出文件。
 * ========================================================= */

import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps/';
const API = 'https://api.steampowered.com';

const USAGE = `
用法：
  node scripts/fetch-steam.mjs --steamid <SteamID64> [选项]
  node scripts/fetch-steam.mjs --vanity <自定义网址> [选项]

选项：
  --out <path>       输出文件（默认与项目同级目录下的 steam-library.json）
  --meta             额外拉取商店简介 / 年份 / 类型（首次较慢，之后走缓存）
  --only-played      只保留玩过的游戏
  --no-free          不包含免费游戏
  --limit <n>        --meta 时最多处理的游戏数
  --lang <lang>      商店语言（默认 schinese）
  --proxy <url>      通过 HTTP 代理访问 Steam（如 http://192.168.50.156:6152），直连不通时用
  -h, --help         显示本帮助

环境变量：
  STEAM_API_KEY      Steam Web API Key（必填，申请地址 https://steamcommunity.com/dev/apikey）
`;

/* ---------------- 参数 ---------------- */
function parseArgs(argv) {
  const out = {
    steamId: null, vanity: null, out: path.resolve(PROJECT_ROOT, '..', 'steam-library.json'),
    meta: false, includeFree: true, onlyPlayed: false, limit: 0, concurrency: 6, lang: 'schinese',
    proxy: null
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--steamid': out.steamId = next(); break;
      case '--vanity': out.vanity = next(); break;
      case '--out': out.out = path.resolve(process.cwd(), next()); break;
      case '--proxy': out.proxy = next(); break;
      case '--meta': out.meta = true; break;
      case '--only-played': out.onlyPlayed = true; break;
      case '--no-free': out.includeFree = false; break;
      case '--limit': out.limit = Number(next()) || 0; break;
      case '--lang': out.lang = next(); break;
      case '--help': case '-h':
        console.log(USAGE);
        process.exit(0);
      default:
        if (a.startsWith('--')) { console.error(`未知参数：${a}`); process.exit(1); }
    }
  }
  return out;
}

/* ---------------- 工具 ---------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, { timeout = 25000, tries = 3 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(timeout),
        headers: { 'user-agent': 'GameLog-fetch-steam/1.0', accept: 'application/json' }
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${res.statusText}${body ? ' — ' + body.slice(0, 180) : ''}`);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}

async function pool(items, limit, worker) {
  const results = [];
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      try { results[i] = await worker(items[i], i); }
      catch (e) { results[i] = null; console.warn(`  ! ${items[i]} → ${e.message}`); }
    }
  });
  await Promise.all(runners);
  return results;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const args = parseArgs(process.argv);

  // 代理：Node 需要 NODE_USE_ENV_PROXY=1 才会读取 HTTPS_PROXY/HTTP_PROXY
  if (args.proxy) {
    if (process.env.NODE_USE_ENV_PROXY !== '1') {
      const env = Object.assign({}, process.env, {
        NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: args.proxy, HTTP_PROXY: args.proxy
      });
      const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env });
      process.exit(r.status == null ? 1 : r.status);
    }
    process.env.HTTPS_PROXY = args.proxy;
    process.env.HTTP_PROXY = args.proxy;
    console.log(`· 通过代理访问 Steam：${args.proxy}`);
  }

  const key = process.env.STEAM_API_KEY || process.env.STEAM_KEY || '';

  if (!key) {
    console.error('\n[缺少 Steam API Key]\n');
    console.error('  PowerShell：');
    console.error('    $env:STEAM_API_KEY = "你的 API Key"');
    console.error('  CMD：');
    console.error('    set STEAM_API_KEY=你的 API Key');
    console.error('\n  Key 申请地址：https://steamcommunity.com/dev/apikey');
    console.error('  （脚本只从环境变量读取，不会写入任何输出文件）\n');
    process.exit(1);
  }
  if (!args.steamId && !args.vanity) {
    console.error('请通过 --steamid <SteamID64> 或 --vanity <自定义网址> 指定账号。');
    process.exit(1);
  }

  // 1) 解析 SteamID
  let steamId = args.steamId;
  let steamId2 = null;
  let profileUrl = null;

  if (args.vanity) {
    console.log('· 解析自定义网址…');
    const v = await fetchJson(`${API}/ISteamUser/ResolveVanityURL/v0001/?vanityurl=${encodeURIComponent(args.vanity)}&key=${encodeURIComponent(key)}`);
    if (!v || !v.response || !v.response.steamid) {
      throw new Error('自定义网址解析失败：' + (v && v.response && v.response.message ? v.response.message : '未找到该网址'));
    }
    steamId = v.response.steamid;
    console.log(`  → SteamID64 ${steamId}`);
  }
  if (!/^\d{17}$/.test(String(steamId))) {
    throw new Error(`SteamID64 格式不对：${steamId}（应为 17 位数字）`);
  }

  // 2) 拉取游戏库
  console.log('· 拉取游戏库…');
  const ownedUrl = `${API}/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}` +
    `&steamid=${steamId}&include_appinfo=true&include_played_free_games=${args.includeFree}&format=json`;
  const owned = await fetchJson(ownedUrl);
  let games = owned && owned.response && owned.response.games;
  if (!games) {
    throw new Error('没有返回游戏列表。请确认：① API Key 有效；② Steam 个人资料 →「游戏详情」设为公开。');
  }
  console.log(`  → 拿到 ${games.length} 款游戏`);

  // 账号概览（用于 steamId2 / 头像）
  try {
    const sum = await fetchJson(`${API}/ISteamUser/GetPlayerSummaries/v0002/?key=${encodeURIComponent(key)}&steamids=${steamId}`);
    const p = sum && sum.response && sum.response.players && sum.response.players[0];
    if (p) {
      steamId2 = p.steamid2 || null;
      profileUrl = p.profileurl || `https://steamcommunity.com/profiles/${steamId}`;
      console.log(`  → 昵称：${p.personaname || '未知'}，最后登录：${p.lastlogoff ? new Date(p.lastlogoff * 1000).toISOString().slice(0, 10) : '未知'}`);
    }
  } catch { /* 概览失败不影响主流程 */ }

  if (args.onlyPlayed) games = games.filter((g) => (g.playtime_forever || 0) > 0);

  // 3) 可选：商店元数据
  let metaMap = {};
  if (args.meta) {
    const cachePath = path.join(PROJECT_ROOT, 'data', '.cache', 'appdetails.json');
    let cache = {};
    if (existsSync(cachePath)) {
      try { cache = JSON.parse(await readFile(cachePath, 'utf8')); } catch { cache = {}; }
    }
    const targets = games.slice(0, args.limit > 0 ? args.limit : games.length);
    console.log(`· 拉取商店元数据（${targets.length} 款，首次会慢一些，之后走缓存）…`);
    let done = 0;
    await pool(targets, args.concurrency, async (g) => {
      const appid = g.appid;
      if (cache[appid]) { metaMap[appid] = cache[appid]; done++; return; }
      const d = await fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=${args.lang}&cc=cn`, { tries: 2, timeout: 20000 });
      const entry = d && d[appid];
      if (entry && entry.success && entry.data) {
        const genres = (entry.data.genres || []).map((x) => x.description).filter(Boolean);
        let releaseYear = null;
        if (entry.data.release_date && entry.data.release_date.date) {
          const y = entry.data.release_date.date.match(/(\d{4})/);
          if (y) releaseYear = Number(y[1]);
        }
        const rec = {
          genres,
          releaseYear,
          shortDescription: entry.data.short_description || '',
          storeName: entry.data.name || ''
        };
        cache[appid] = rec;
        metaMap[appid] = rec;
      }
      done++;
      if (done % 25 === 0) console.log(`  · ${done}/${targets.length}`);
    });
    try {
      await mkdir(path.dirname(cachePath), { recursive: true });
      await writeFile(cachePath, JSON.stringify(cache), 'utf8');
    } catch (e) { console.warn('  ! 元数据缓存写入失败：' + e.message); }
  }

  // 4) 组装输出
  const now = Date.now();
  const outGames = games.map((g) => {
    const m = metaMap[g.appid] || {};
    return {
      appid: g.appid,
      name: g.name || (m.storeName || `App ${g.appid}`),
      cover: CDN + g.appid + '/library_600x900.jpg',
      capsule: CDN + g.appid + '/capsule_sm_120.jpg',
      header: CDN + g.appid + '/header.jpg',
      playtimeForever: g.playtime_forever || 0,
      playtime2Weeks: g.playtime_2weeks || 0,
      lastPlayed: g.rtime_last_played ? new Date(g.rtime_last_played * 1000).toISOString() : null,
      platforms: {
        windows: (g.playtime_windows_forever || 0) > 0,
        mac: (g.playtime_mac_forever || 0) > 0,
        linux: (g.playtime_linux_forever || 0) > 0,
        deck: (g.playtime_deck_forever || 0) > 0
      },
      genres: m.genres || [],
      releaseYear: m.releaseYear || null,
      shortDescription: m.shortDescription || '',
      ownedAt: new Date(now).toISOString()
    };
  });

  const payload = {
    app: 'steam-library',
    version: 1,
    generatedAt: new Date(now).toISOString(),
    steamId,
    steamId2,
    profileUrl: profileUrl || `https://steamcommunity.com/profiles/${steamId}`,
    gameCount: outGames.length,
    totalPlaytimeHours: Math.round(outGames.reduce((s, g) => s + g.playtimeForever, 0) / 60),
    games: outGames
  };

  await mkdir(path.dirname(args.out), { recursive: true });
  await writeFile(args.out, JSON.stringify(payload, null, 2), 'utf8');

  console.log('\n✅ 完成');
  console.log(`   文件：${args.out}`);
  console.log(`   游戏：${payload.gameCount} 款，累计 ${payload.totalPlaytimeHours} 小时`);
  console.log('\n下一步：打开网站 → 「Steam 接入」→ 方式 B「导入 steam-library.json」→ 选择上面这个文件。');
  console.log('（该文件只含游戏信息，不含 API Key）');
}

main().catch((e) => {
  console.error('\n❌ 失败：' + (e && e.message ? e.message : e));
  const msg = String(e && e.message ? e.message : e);
  if (/fetch failed|timeout|ECONNREFUSED|ENOTFOUND|UND_ERR/i.test(msg)) {
    console.error('看起来是网络不通（不是 Key 的问题）。可以加代理重试，例如：');
    console.error('  node scripts/fetch-steam.mjs --steamid 76561198000000000 --proxy http://192.168.50.156:6152');
  } else {
    console.error('常见原因：API Key 无效 / 个人资料未公开 / SteamID64 填错。');
  }
  process.exit(1);
});
