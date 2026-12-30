// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// First-party Steam Community games-list parser for optional delisted-game
// recovery. Pure ES module (no DOMParser dependency) so it runs identically
// in Chrome MV3 service workers, Firefox background pages, and Node tests.

const STEAM_ID64_RE = /^\d{17}$/u;
const AUXILIARY_CLIENT_RE = /(?:\s*[-–—:]\s*(?:public\s+test|test\s+server|unstable|beta\s+test|pts|ptr|playtest|demo|sdk|dedicated\s+server)\s*$|\((?:public\s+test|test\s+server|unstable|playtest|demo)\)\s*$)/iu;

export function validSteamId64(value) {
  const text = String(value ?? '').trim();
  return STEAM_ID64_RE.test(text) ? text : '';
}

function validAppId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return '';
  const text = String(value).trim();
  if (!/^\d+$/u.test(text)) return '';
  const num = Number(text);
  return Number.isSafeInteger(num) && num > 0 && num <= 0xffffffff ? String(num) : '';
}

function cleanTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

export function isSteamCommunityAuxiliaryTitle(title) {
  const cleaned = cleanTitle(title);
  return Boolean(cleaned) && AUXILIARY_CLIENT_RE.test(cleaned);
}

function extractValveSsrJson(html) {
  if (typeof html !== 'string' || !html) return null;
  const openRe = /<script\b[^>]*\bid=["']valve-ssr-data["'][^>]*>/iu;
  const openMatch = openRe.exec(html);
  if (!openMatch) return null;
  const start = openMatch.index + openMatch[0].length;
  const end = html.indexOf('</script>', start);
  if (end < 0) return null;
  try {
    return JSON.parse(html.slice(start, end));
  } catch {
    return null;
  }
}

function extractGamesFromQueryData(queryDataRaw) {
  let queryData = queryDataRaw;
  if (typeof queryDataRaw === 'string') {
    try { queryData = JSON.parse(queryDataRaw); } catch { return []; }
  }
  const queries = Array.isArray(queryData?.queries) ? queryData.queries : [];
  for (const query of queries) {
    const data = query?.state?.data;
    if (Array.isArray(data) && data.length && data.every(row => row && typeof row === 'object' && 'appid' in row && 'name' in row)) {
      return data;
    }
  }
  return [];
}

/**
 * Parse raw HTML from https://steamcommunity.com/my/games/?tab=all.
 * Requires explicit logged-in own-profile SteamID64 proof before returning games.
 */
export function parseSteamCommunityGamesHtml(html) {
  const root = extractValveSsrJson(html);
  if (!root || typeof root !== 'object') {
    return { ok: false, loggedIn: false, ownProfile: false, steamId: '', games: [] };
  }
  const loggedIn = root.UserConfig?.logged_in === true;
  const userSteamId = validSteamId64(root.UserConfig?.steamid);
  if (!loggedIn || !userSteamId) {
    return { ok: true, loggedIn: false, ownProfile: false, steamId: '', games: [] };
  }

  let ownProfile = false;
  let profileSteamId = '';
  for (const entryRaw of Array.isArray(root.loaderData) ? root.loaderData : []) {
    let entry = entryRaw;
    if (typeof entryRaw === 'string') {
      try { entry = JSON.parse(entryRaw); } catch { continue; }
    }
    if (entry && typeof entry === 'object' && typeof entry.bOwnProfile === 'boolean') {
      ownProfile = entry.bOwnProfile === true;
      profileSteamId = validSteamId64(entry.steamid);
      break;
    }
  }
  if (!ownProfile || profileSteamId !== userSteamId) {
    return { ok: true, loggedIn: true, ownProfile: false, steamId: userSteamId, games: [] };
  }

  const rawGames = extractGamesFromQueryData(root.renderContext?.queryData);
  const byId = new Map();
  for (const row of rawGames) {
    if (row?.family_shared === true) continue;
    const appId = validAppId(row?.appid);
    const title = cleanTitle(row?.name);
    if (!appId || !title || title.length > 500 || byId.has(appId)) continue;
    byId.set(appId, { appId, title, auxiliary: isSteamCommunityAuxiliaryTitle(title) });
  }
  return { ok: true, loggedIn: true, ownProfile: true, steamId: userSteamId, games: [...byId.values()] };
}

/**
 * Fetch and filter https://steamcommunity.com/my/games/?tab=all for a bounded
 * set of unresolved owned AppIDs, enforcing exact SteamID64 continuity.
 */
export async function fetchSteamCommunityFallback({ expectedSteamId, appIds, fetchImpl = globalThis.fetch } = {}) {
  const expectedId = validSteamId64(expectedSteamId);
  if (!expectedId) return { status: 'invalid-identity', matched: [], auxiliary: [] };
  const requested = new Set((Array.isArray(appIds) ? appIds : []).map(validAppId).filter(Boolean));
  if (!requested.size) return { status: 'ok', matched: [], auxiliary: [] };

  let response;
  try {
    response = await fetchImpl('https://steamcommunity.com/my/games/?tab=all', {
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow',
      signal: globalThis.AbortSignal?.timeout(20_000)
    });
  } catch {
    return { status: 'network-error', matched: [], auxiliary: [] };
  }
  if (!response?.ok) {
    return { status: response?.status === 401 || response?.status === 403 ? 'signed-out' : 'http-error', matched: [], auxiliary: [] };
  }
  try {
    const finalUrl = new URL(String(response.url || 'https://steamcommunity.com/my/games/?tab=all'));
    if (finalUrl.origin !== 'https://steamcommunity.com' || finalUrl.pathname.startsWith('/login')) {
      return { status: 'signed-out', matched: [], auxiliary: [] };
    }
  } catch {
    return { status: 'parse-error', matched: [], auxiliary: [] };
  }
  let html;
  try { html = await response.text(); } catch { return { status: 'parse-error', matched: [], auxiliary: [] }; }
  const parsed = parseSteamCommunityGamesHtml(html);
  if (!parsed.ok) return { status: 'parse-error', matched: [], auxiliary: [] };
  if (!parsed.loggedIn || !parsed.steamId) return { status: 'signed-out', matched: [], auxiliary: [] };
  if (!parsed.ownProfile || parsed.steamId !== expectedId) {
    return { status: 'account-mismatch', matched: [], auxiliary: [] };
  }

  const matched = [];
  const auxiliary = [];
  for (const game of parsed.games) {
    if (!requested.has(game.appId)) continue;
    if (game.auxiliary) auxiliary.push({ appId: game.appId, title: game.title });
    else matched.push({ appId: game.appId, title: game.title });
  }
  return { status: 'ok', matched, auxiliary };
}
