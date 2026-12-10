// Soft Core 월드 무대 명단 관리 페이지(Cloudflare Worker)
// 비밀번호로 들어와 무대·백스테이지에 올라갈 사람 명단을 고친다. 저장하면 softcore-data 저장소의 members.txt에 커밋되고, 저장소의 자동 반영이 1~2분 뒤 월드가 받는 주소에 올린다
// 이 Worker의 Settings → Variables and Secrets에 비밀 값 두 개가 있어야 한다
//   GITHUB_TOKEN   : softcore-data 저장소의 Contents 읽기·쓰기 토큰
//   ADMIN_PASSWORD : 이 페이지 비밀번호. 바꾸면 들어와 있던 사람도 모두 새 비밀번호를 넣어야 한다

const REPO = "MissingE/softcore-data", BRANCH = "main", SITE = "https://missinge.github.io/softcore-data/";
const COOKIE = "softcore_s", DAYS = 30, MAX_NAMES = 300;
const HEAD_LINE = "# 한 줄에 한 명씩 VRChat 닉네임을 적으세요. '#'으로 시작하는 줄은 무시됩니다.\n";
const enc = new TextEncoder();

export default {
  async fetch(req, env)
  {
    const path = new URL(req.url).pathname, method = req.method;
    try
    {
      if (!env.GITHUB_TOKEN || !env.ADMIN_PASSWORD)
      {
        const missing = ["GITHUB_TOKEN", "ADMIN_PASSWORD"].filter((k) => !env[k]).join(", ");
        return page(SETUP_PAGE.replace("<!--missing-->", missing), 503);
      }
      if (path === "/login")
      {
        return method === "POST" ? await login(req, env) : new Response(null, { status: 303, headers: { Location: "/" } });
      }
      if (path === "/logout")
      {
        return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": cookie("", 0) } });
      }
      if (!(await session(req, env)))
      {
        return path.startsWith("/api/") ? json({ error: "다시 로그인해 주세요" }, 401) : page(loginPage(""));
      }
      if (path === "/" && method === "GET")
      {
        return page(APP_PAGE);
      }
      if (path === "/api/state" && method === "GET")
      {
        return await state(env);
      }
      if (path === "/api/members" && method === "PUT")
      {
        return await saveMembers(req, env);
      }
      return new Response("Not found", { status: 404 });
    }
    catch (e)
    {
      return json({ error: String((e && e.message) || e) }, 500);
    }
  },
};

// ---------------------------------------------------------------- 로그인: 비밀번호로 서명한 만료 시각을 쿠키로 30일 쓴다(서버에 저장하는 것은 없음)
function cookie(value, age)
{
  return COOKIE + "=" + value + "; Path=/; Max-Age=" + age + "; HttpOnly; Secure; SameSite=Lax";
}

async function hmacKey(env)
{
  return crypto.subtle.importKey("raw", enc.encode("softcore:" + env.ADMIN_PASSWORD), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function b64(a)
{
  let s = "";
  for (let i = 0; i < a.length; i += 0x8000)
  {
    s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function b64url(buf)
{
  return b64(new Uint8Array(buf)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s)
{
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
}

async function session(req, env)
{
  const raw = (req.headers.get("Cookie") || "").split(/;\s*/).find((s) => s.startsWith(COOKIE + "="));
  if (!raw)
  {
    return false;
  }
  const v = raw.slice(COOKIE.length + 1), dot = v.indexOf(".");
  if (dot < 1)
  {
    return false;
  }
  try
  {
    const until = v.slice(0, dot);
    return Number(until) > Date.now() && (await crypto.subtle.verify("HMAC", await hmacKey(env), unb64url(v.slice(dot + 1)), enc.encode(until)));
  }
  catch
  {
    return false;
  }
}

async function login(req, env)
{
  const pw = String((await req.formData()).get("password") || ""), key = await hmacKey(env);
  // 두 값의 서명을 끝까지 비교해서 몇 글자가 맞았는지 시간으로 새지 않게 한다
  const a = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(pw))), b = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(env.ADMIN_PASSWORD)));
  let diff = 0;
  for (let i = 0; i < a.length; i++)
  {
    diff |= a[i] ^ b[i];
  }
  if (diff !== 0)
  {
    await new Promise((r) => setTimeout(r, 800));
    return page(loginPage("비밀번호가 맞지 않습니다"), 401);
  }
  const until = String(Date.now() + DAYS * 864e5), sig = await crypto.subtle.sign("HMAC", key, enc.encode(until));
  return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": cookie(until + "." + b64url(sig), DAYS * 86400) } });
}

// ---------------------------------------------------------------- GitHub 저장소 읽기·쓰기
async function gh(env, path, init = {})
{
  const r = await fetch("https://api.github.com/repos/" + REPO + path, { ...init, headers: { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "softcore-admin", "X-GitHub-Api-Version": "2022-11-28", ...(init.headers || {}) } });
  if (r.status === 401 || r.status === 403)
  {
    throw new Error("저장소 토큰(GITHUB_TOKEN)이 맞지 않거나 권한이 없습니다. 토큰의 Contents가 Read and write인지 확인해 주세요");
  }
  return r;
}

async function fail(r)
{
  const j = await r.json().catch(() => ({}));
  return new Error("저장하지 못했습니다 (GitHub " + r.status + (j.message ? ": " + j.message : "") + ")");
}

function text64(s)
{
  return new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0))).replace(/^﻿/, "").replace(/\r/g, "");
}

async function state(env)
{
  const r = await gh(env, "/contents/members.txt?ref=" + BRANCH);
  if (r.status === 404)
  {
    return json({ names: [], sha: "", site: SITE });
  }
  if (!r.ok)
  {
    throw await fail(r);
  }
  const f = await r.json();
  const names = text64(f.content).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return json({ names, sha: f.sha, site: SITE });
}

async function saveMembers(req, env)
{
  const body = await req.json(), seen = new Set(), names = [];
  for (const raw of Array.isArray(body.names) ? body.names : [])
  {
    const name = String(raw).replace(/[\r\n\t]/g, " ").trim().slice(0, 100);
    if (name && !name.startsWith("#") && !seen.has(name.toLowerCase()) && names.length < MAX_NAMES)
    {
      seen.add(name.toLowerCase());
      names.push(name);
    }
  }
  const put = { message: "무대 명단 수정", branch: BRANCH, content: b64(enc.encode(HEAD_LINE + names.join("\n") + (names.length ? "\n" : ""))) };
  if (body.sha)
  {
    put.sha = String(body.sha);
  }
  // 페이지를 연 뒤 다른 사람이 명단을 바꿨으면 덮어쓰지 않고 새로고침하게 한다
  const r = await gh(env, "/contents/members.txt", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(put) });
  if (r.status === 409 || r.status === 422)
  {
    return json({ error: "그 사이 다른 사람이 명단을 바꿨습니다. 새로고침한 뒤 다시 고쳐 주세요" }, 409);
  }
  if (!r.ok)
  {
    throw await fail(r);
  }
  return json({ ok: true, count: names.length, sha: (await r.json()).content.sha });
}

// ---------------------------------------------------------------- 응답
const SITE_ORIGIN = new URL(SITE).origin;
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self' " + SITE_ORIGIN + "; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function json(obj, status = 200)
{
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function page(body, status = 200)
{
  return new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": CSP } });
}

const HEAD = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>Soft Core 무대 명단</title>
<style>
:root{--bg:#fbf4f6;--card:#fff;--ink:#3b2733;--soft:#8c6a79;--rose:#c9627f;--line:#efd9e0}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,"Malgun Gothic","Apple SD Gothic Neo",sans-serif;background:var(--bg);color:var(--ink)}
.wrap{max-width:720px;margin:auto;padding:16px}h1{font-size:22px;margin:4px 0 6px;font-weight:600}h1 small{font-size:13px;color:var(--soft);font-weight:400;margin-left:6px}
.box{background:var(--card);border-radius:14px;padding:16px;box-shadow:0 1px 4px #0001}
.btn{display:inline-block;border:0;background:var(--rose);color:#fff;border-radius:9px;padding:9px 16px;font-size:14px;cursor:pointer;text-decoration:none;font-family:inherit}
.btn.sub{background:#fff;color:var(--rose);border:1px solid var(--rose)}.btn:disabled{opacity:.5;cursor:default}
textarea{width:100%;min-height:260px;font-size:15px;line-height:1.6;padding:10px 12px;border:1px solid var(--line);border-radius:9px;font-family:inherit;resize:vertical}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px}.msg{font-size:13px;color:var(--soft);line-height:1.6}
.top{display:flex;justify-content:space-between;align-items:center;gap:8px}.err{color:#c0244f;font-size:14px}
input[type=password]{font-size:16px;padding:10px;border:1px solid var(--line);border-radius:9px;width:100%;margin:10px 0}
.live{margin-top:14px;font-size:13px;color:var(--soft)}.live b{color:var(--ink)}
</style>`;

function loginPage(error)
{
  return HEAD + `<div class="wrap" style="max-width:380px;margin-top:12vh"><div class="box"><h1>Soft Core 무대 명단</h1>
<form method="post" action="/login"><input type="password" name="password" placeholder="비밀번호" autocomplete="current-password" autofocus required>` + (error ? `<p class="err">${error}</p>` : "") + `<button class="btn" style="width:100%">들어가기</button></form></div></div></html>`;
}

const SETUP_PAGE = HEAD + `<div class="wrap" style="max-width:560px;margin-top:10vh"><div class="box"><h1>설정이 아직 덜 됐습니다</h1>
<p class="msg">Cloudflare에서 이 Worker의 <b>Settings → Variables and Secrets</b>에 <b><!--missing--></b> 비밀 값을 넣고 <b>Deploy</b>를 눌러 주세요.</p></div></div></html>`;

const APP_PAGE = HEAD + `<div class="wrap"><div class="top"><h1>Soft Core 무대 명단<small>구름 위 공연장</small></h1><a class="btn sub" href="/logout">나가기</a></div>
<div class="box"><p class="msg" style="margin-top:0">무대와 무대 뒤(백스테이지)에 올라갈 사람의 VRChat 닉네임을 <b>한 줄에 한 명씩</b>, 띄어쓰기까지 똑같이 적고 <b>저장</b>을 누르세요. 영어 대소문자는 가리지 않습니다.<br>명단에 있는 사람은 백스테이지 조작판(마이크 · 영상 · 낮/밤 · 오프닝)도 쓸 수 있습니다. 빼려면 그 줄을 지우고 저장합니다.</p>
<textarea id="names" spellcheck="false" placeholder="불러오는 중"></textarea>
<div class="row"><button class="btn" id="save">저장</button><span class="msg" id="msg"></span></div>
<div class="live" id="live"></div></div>
<p class="msg">저장하면 1~2분 뒤 월드에 반영됩니다. 월드 안 사람들은 1분마다 명단을 다시 받으므로 다시 들어올 필요가 없습니다.</p></div>
<script>
const $ = (s) => document.querySelector(s);
let sha = "", site = "";
async function call(path, opts)
{
  const r = await fetch(path, opts);
  if (r.status === 401)
  {
    location.href = "/";
    throw new Error("다시 로그인해 주세요");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok)
  {
    throw new Error(j.error || "오류가 났습니다 (" + r.status + ")");
  }
  return j;
}
// 월드가 지금 받는 명단(GitHub Pages)을 함께 보여 줘서 반영됐는지 알 수 있게 한다
async function live()
{
  try
  {
    const t = await (await fetch(site + "stage.txt?t=" + Date.now(), { cache: "no-store" })).text();
    const n = t.split("\\n").filter((l) => l.startsWith("m ")).length;
    $("#live").innerHTML = "월드에 반영된 명단: <b>" + n + "명</b>";
  }
  catch
  {
    $("#live").textContent = "";
  }
}
async function load()
{
  const s = await call("/api/state");
  sha = s.sha; site = s.site;
  $("#names").value = s.names.join("\\n"); $("#names").placeholder = "예) 닉네임";
  live();
}
$("#save").onclick = async () =>
{
  const b = $("#save"); b.disabled = true; $("#msg").textContent = "저장하는 중";
  try
  {
    const names = $("#names").value.split("\\n").map((x) => x.trim()).filter(Boolean);
    const j = await call("/api/members", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ names, sha }) });
    sha = j.sha;
    $("#msg").textContent = j.count + "명 저장했습니다. 1~2분 뒤 월드에 반영됩니다.";
    setTimeout(live, 90000);
  }
  catch (e)
  {
    $("#msg").textContent = e.message;
  }
  b.disabled = false;
};
load().catch((e) => { $("#msg").textContent = e.message; });
</script></html>`;
