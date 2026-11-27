import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import * as cheerio from 'cheerio';
import JSZip from 'jszip';

function parseGithubRepo(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  const match = urlStr.match(/github\.com\/([^\/]+)\/([^\/#\?]+)/i);
  if (match) {
    const user = match[1];
    let repo = match[2];
    if (repo.endsWith('.git')) repo = repo.slice(0, -4);
    return { user, repo };
  }
  return null;
}

function extractBoothItemId(urlStr) {
  if (!urlStr) return null;
  const match = urlStr.match(/booth\.pm\/(?:[a-z]{2}\/)?items\/(\d+)/i) || urlStr.match(/\/items\/(\d+)/i);
  return match ? match[1] : null;
}

function mapTopicsToCategory(topics = []) {
  if (!Array.isArray(topics) || topics.length === 0) return 'その他';
  const lower = topics.map((t) => String(t).toLowerCase().trim());
  const categories = [];

  for (const topic of lower) {
    if (topic === 'ymm4-audio-effect') categories.push('音声エフェクト');
    else if (topic === 'ymm4-video-effect' || topic === 'ymm4-effect') categories.push('映像エフェクト');
    else if (topic === 'ymm4-transition') categories.push('トランジション');
    else if (topic === 'ymm4-shape') categories.push('図形');
    else if (topic === 'ymm4-tachie') categories.push('立ち絵');
    else if (topic === 'ymm4-video-source') categories.push('動画アイテム');
    else if (topic === 'ymm4-image-source') categories.push('画像アイテム');
    else if (topic === 'ymm4-audio-source' || topic === 'ymm4-voice') categories.push('音声');
    else if (topic === 'ymm4-video-writer' || topic === 'ymm4-video-exporter' || topic === 'ymm4-exporter') categories.push('映像出力');
    else if (topic === 'ymm4-text-completion') categories.push('テキスト');
    else if (topic === 'ymm4-importer') categories.push('インポーター');
  }

  if (categories.length > 0) {
    return Array.from(new Set(categories)).join('、');
  }

  const joined = lower.join(' ');
  if (joined.includes('effect') || joined.includes('エフェクト')) return 'エフェクト';
  if (joined.includes('transition') || joined.includes('トランジション') || joined.includes('scene')) return 'トランジション';
  if (joined.includes('item') || joined.includes('アイテム') || joined.includes('object')) return 'アイテム';
  return 'その他 (GitHub)';
}

function getPluginKey(p) {
  if (p.githubUser && p.githubRepo) {
    return `gh:${String(p.githubUser).toLowerCase()}/${String(p.githubRepo).toLowerCase()}`;
  }
  const boothId = extractBoothItemId(p.url);
  if (boothId) {
    return `booth:${boothId}`;
  }
  if (p.url) {
    return `url:${String(p.url).split('?')[0].split('#')[0].toLowerCase().replace(/\/$/, '')}`;
  }
  return `id:${p.id}`;
}

const COMMON_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,text/yaml,text/plain,*/*;q=0.8',
  'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function buildGithubHeaders(extra = {}) {
  const headers = {
    ...COMMON_HEADERS,
    'Accept': 'application/vnd.github+json',
    ...extra
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

const MAX_ZIP_CHECK_BYTES = 50 * 1024 * 1024; // 50MB

async function hasValidYmm4ReleaseAssets(owner, repo) {
  const releasesUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=5`;
  try {
    const res = await fetchWithRetry(releasesUrl, { headers: buildGithubHeaders() }, {
      retries: 1,
      timeoutMs: 10000,
      label: `Releases ${owner}/${repo}`
    });
    if (!res || !res.ok) {
      return { ok: false, valid: false, latestTag: null };
    }
    const releases = await res.json();
    if (!Array.isArray(releases) || releases.length === 0) {
      return { ok: true, valid: false, latestTag: null };
    }

    const latestTag = releases[0]?.tag_name || null;

    // 1. Check direct .ymme / .dll assets first (fast path)
    for (const rel of releases) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      for (const asset of assets) {
        if (asset.name && /\.(ymme|dll)$/i.test(asset.name)) {
          return { ok: true, valid: true, latestTag };
        }
      }
    }

    // 2. Check inside .zip release assets
    let zipChecked = 0;
    for (const rel of releases) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      for (const asset of assets) {
        if (zipChecked >= 3) break;
        if (!asset.name || !/\.zip$/i.test(asset.name) || !asset.browser_download_url) continue;
        if (typeof asset.size === 'number' && asset.size > MAX_ZIP_CHECK_BYTES) continue;

        zipChecked++;
        try {
          const zipRes = await fetchWithRetry(asset.browser_download_url, {
            headers: { 'User-Agent': COMMON_HEADERS['User-Agent'] }
          }, { retries: 1, timeoutMs: 15000, label: `ZIP ${asset.name}` });
          if (!zipRes || !zipRes.ok) continue;

          const buf = await zipRes.arrayBuffer();
          if (buf.byteLength > MAX_ZIP_CHECK_BYTES) continue;

          const zip = await JSZip.loadAsync(buf);
          const hasPluginBinary = Object.keys(zip.files).some((fileName) => {
            const entry = zip.files[fileName];
            return entry && !entry.dir && /\.(ymme|dll)$/i.test(fileName);
          });
          if (hasPluginBinary) {
            return { ok: true, valid: true, latestTag };
          }
        } catch (e) {
          console.warn(`Failed to inspect zip ${asset.name} in ${owner}/${repo}:`, e.message);
        }
      }
      if (zipChecked >= 3) break;
    }

    return { ok: true, valid: false, latestTag };
  } catch (e) {
    console.warn(`Release asset check failed for ${owner}/${repo}:`, e.message);
    return { ok: false, valid: false, latestTag: null };
  }
}

async function fetchWithRetry(url, options = {}, config = {}) {
  const { retries = 3, timeoutMs = 15000, backoffMs = 1000, label = url } = config;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);

      if (res.ok) {
        return res;
      }

      const isRetryableStatus = res.status === 429 || res.status >= 500 || res.status === 408;
      // GitHub rate limit with retry-after or short reset
      const isGhRateLimit = res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0';

      if ((isRetryableStatus || isGhRateLimit) && attempt < retries) {
        const retryAfter = res.headers.get('retry-after');
        let waitMs = backoffMs * Math.pow(2, attempt);
        if (retryAfter) {
          const sec = parseInt(retryAfter, 10);
          if (!isNaN(sec) && sec > 0 && sec <= 30) {
            waitMs = sec * 1000;
          }
        }
        console.warn(`[Retry ${attempt + 1}/${retries}] ${label} returned HTTP ${res.status}, waiting ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }

      return res;
    } catch (err) {
      clearTimeout(timer);
      if (attempt < retries) {
        const waitMs = backoffMs * Math.pow(2, attempt);
        console.warn(`[Retry ${attempt + 1}/${retries}] ${label} error (${err.name === 'AbortError' ? 'Timeout' : err.message}), waiting ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
  return null;
}

function loadPreviousDatabase() {
  const candidates = [
    path.resolve('data', 'plugins-db.json'),
    path.resolve('public', 'plugins-data.json')
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (parsed && Array.isArray(parsed.plugins) && parsed.plugins.length > 0) {
          console.log(`Loaded previous database fallback from ${path.relative(process.cwd(), filePath)} (${parsed.plugins.length} plugins).`);
          return parsed;
        }
      }
    } catch (e) {
      console.warn(`Failed to read previous DB ${filePath}:`, e.message);
    }
  }
  return null;
}

async function main() {
  console.log('Fetching YMM4 plugins data at build time...');
  const prevDb = loadPreviousDatabase();
  const prevPluginMap = new Map();
  if (prevDb && Array.isArray(prevDb.plugins)) {
    for (const p of prevDb.plugins) {
      prevPluginMap.set(getPluginKey(p), p);
    }
  }

  // 1. Fetch YMM4 latest version from manjubox RSS or GitHub releases/tags
  let ymm4Version = '不明';
  try {
    const rssRes = await fetchWithRetry('https://manjubox.net/rss.xml', { headers: COMMON_HEADERS }, { retries: 2, timeoutMs: 12000, label: 'manjubox RSS' });
    if (rssRes && rssRes.ok) {
      const xmlText = await rssRes.text();
      const match = xmlText.match(/ゆっくりMovieMaker\s+(?:v|ver\.?)?\s*([4-9]\.\d+(?:\.\d+)?(?:\.\d+)?)/i) || xmlText.match(/v?4\.\d+(?:\.\d+)?(?:\.\d+)?/i);
      if (match) {
        let ver = match[1] || match[0];
        if (!ver.toLowerCase().startsWith('v')) ver = 'v' + ver;
        ymm4Version = ver;
        console.log(`Fetched YMM4 latest version from RSS: ${ymm4Version}`);
      }
    }
  } catch (e) {
    console.warn('Failed to fetch YMM4 version from RSS:', e.message);
  }

  if (ymm4Version === '不明') {
    for (const ghUrl of [
      'https://api.github.com/repos/manju-summoner/YukkuriMovieMaker4/tags',
      'https://api.github.com/repos/manju-summoner/YukkuriMovieMaker4/releases/latest'
    ]) {
      try {
        const ghRes = await fetchWithRetry(ghUrl, { headers: buildGithubHeaders() }, { retries: 2, timeoutMs: 10000, label: ghUrl });
        if (ghRes && ghRes.ok) {
          const data = await ghRes.json();
          const tagName = Array.isArray(data) ? data[0]?.name : data?.tag_name;
          if (tagName) {
            let ver = String(tagName).trim();
            if (!ver.toLowerCase().startsWith('v')) ver = 'v' + ver;
            ymm4Version = ver;
            console.log(`Fetched YMM4 latest version from GitHub: ${ymm4Version}`);
            break;
          }
        }
      } catch (e) {
        console.warn(`Failed to fetch YMM4 version from ${ghUrl}:`, e.message);
      }
    }
  }

  if (ymm4Version === '不明' && prevDb?.ymm4Version && prevDb.ymm4Version !== '不明') {
    ymm4Version = prevDb.ymm4Version;
    console.log(`Using previous YMM4 version as fallback: ${ymm4Version}`);
  }

  // 2. Fetch ymm4plugins.yml and github/list
  let yamlText = '';
  try {
    const res = await fetchWithRetry('https://manjubox.net/ymm4plugins.yml', { headers: COMMON_HEADERS }, { retries: 3, timeoutMs: 15000, label: 'ymm4plugins.yml' });
    if (res && res.ok) {
      yamlText = await res.text();
      console.log(`Fetched ymm4plugins.yml successfully (${yamlText.length} bytes).`);
    } else {
      console.error(`Failed to fetch ymm4plugins.yml, status: ${res?.status}`);
    }
  } catch (e) {
    console.error('Failed to fetch ymm4plugins.yml:', e.message);
  }

  let githubList = [];
  let githubListSuccess = false;
  try {
    const res = await fetchWithRetry('https://manjubox.net/api/ymm4plugins/github/list', { headers: COMMON_HEADERS }, { retries: 3, timeoutMs: 15000, label: 'github/list' });
    if (res && res.ok) {
      const parsed = await res.json();
      if (Array.isArray(parsed)) {
        githubList = parsed;
        githubListSuccess = true;
        console.log(`Fetched github/list successfully (${githubList.length} items).`);
      }
    } else {
      console.error(`Failed to fetch github/list, status: ${res?.status}`);
    }
  } catch (e) {
    console.error('Failed to fetch github/list:', e.message);
  }

  let yamlRawData = null;
  if (yamlText) {
    try {
      yamlRawData = yaml.parse(yamlText);
    } catch (e) {
      console.error('Failed to parse YAML:', e.message);
    }
  }

  const ghMap = new Map();
  if (Array.isArray(githubList)) {
    for (const item of githubList) {
      if (item.user && item.repo) {
        ghMap.set(`${item.user.toLowerCase()}/${item.repo.toLowerCase()}`, item);
      } else if (item.full_name) {
        ghMap.set(item.full_name.toLowerCase(), item);
      }
    }
  }

  let rawPluginsList = [];
  if (Array.isArray(yamlRawData)) {
    rawPluginsList = yamlRawData;
  } else if (yamlRawData && typeof yamlRawData === 'object') {
    if (Array.isArray(yamlRawData.plugins)) {
      rawPluginsList = yamlRawData.plugins;
    } else {
      rawPluginsList = Object.values(yamlRawData);
    }
  }

  let normalizedPlugins = [];
  if (rawPluginsList.length > 0) {
    normalizedPlugins = rawPluginsList.map((item, idx) => {
      const id = item.id || `plugin-${idx}`;
      const name = item.name || item.title || item.plugin_name || '無題プラグイン';
      const author = item.author || item.creator || item.user || '不明';
      const type = item.type || item.category || 'その他';
      const description = item.description || item.desc || item.summary || '';
      const url = item.url || item.website || item.homepage || '';

      let links = [];
      if (Array.isArray(item.links)) {
        links = item.links;
      } else if (typeof item.links === 'object' && item.links !== null) {
        links = Object.entries(item.links).map(([key, val]) => ({ name: key, url: val }));
      } else if (typeof item.links === 'string') {
        links = [item.links];
      }

      let ghInfo = parseGithubRepo(url);
      if (!ghInfo) {
        for (const l of links) {
          const linkUrl = typeof l === 'string' ? l : (l.url || l.href || '');
          const parsed = parseGithubRepo(linkUrl);
          if (parsed) {
            ghInfo = parsed;
            break;
          }
        }
      }

      if (!ghInfo && item.github) {
        if (typeof item.github === 'string') {
          ghInfo = parseGithubRepo(item.github);
        } else if (item.github.user && item.github.repo) {
          ghInfo = { user: item.github.user, repo: item.github.repo };
        }
      }

      const isGithub = !!ghInfo;
      const githubUser = ghInfo ? ghInfo.user : null;
      const githubRepo = ghInfo ? ghInfo.repo : null;

      let extraGhData = null;
      if (ghInfo) {
        const key = `${ghInfo.user.toLowerCase()}/${ghInfo.repo.toLowerCase()}`;
        extraGhData = ghMap.get(key) || null;
      }

      const rawIsEnabled = item.isEnabled ?? item.enabled ?? item.is_enabled;
      const isEnabled = rawIsEnabled === false || rawIsEnabled === 'false' ? false : true;

      const publishedAt = item.publishedAt || item.published_at || item.createdAt || item.created_at || item.date || item.releaseDate || item.release_date || (extraGhData ? extraGhData.created_at || extraGhData.published_at : '') || '';

      const pluginObj = {
        id: String(id),
        name: String(name),
        author: String(author),
        type: String(type),
        description: String(description),
        url: url ? String(url) : '',
        links: links.map(l => typeof l === 'string' ? { name: 'Link', url: l } : { name: l.name || 'Link', url: l.url || '#' }),
        isGithub,
        githubUser,
        githubRepo,
        version: item.version || (extraGhData ? extraGhData.latest_tag || extraGhData.tag_name : '') || '',
        updatedAt: item.updated_at || item.updatedAt || (extraGhData ? extraGhData.published_at || extraGhData.created_at || extraGhData.updated_at : '') || '',
        publishedAt,
        isEnabled,
        license: item.license || '',
        tags: Array.isArray(item.tags) ? item.tags : (item.tag ? [item.tag] : []),
        extraGhData
      };

      const prev = prevPluginMap.get(getPluginKey(pluginObj));
      if (prev) {
        if (!pluginObj.extraGhData && prev.extraGhData) pluginObj.extraGhData = prev.extraGhData;
        if (!pluginObj.version && prev.version) pluginObj.version = prev.version;
        if (!pluginObj.updatedAt && prev.updatedAt) pluginObj.updatedAt = prev.updatedAt;
        if (!pluginObj.publishedAt && prev.publishedAt) pluginObj.publishedAt = prev.publishedAt;
        if (!pluginObj.price && prev.price) pluginObj.price = prev.price;
      }

      return pluginObj;
    });
  } else if (prevDb && Array.isArray(prevDb.plugins)) {
    console.warn('ymm4plugins.yml returned empty or failed; falling back to previous official plugins.');
    normalizedPlugins = prevDb.plugins.filter(p => !p.isExternalSource);
  }

  if (githubListSuccess) {
    for (const ghItem of githubList) {
      if (!ghItem.user || !ghItem.repo) continue;
      const exists = normalizedPlugins.some(
        p => p.githubUser?.toLowerCase() === ghItem.user.toLowerCase() && p.githubRepo?.toLowerCase() === ghItem.repo.toLowerCase()
      );
      if (!exists) {
        const isReleaseTag = (s) => !s || /^v?\d+(\.\d+)*/i.test(String(s).trim()) || /^【?v?\d+/i.test(String(s).trim()) || String(s).toLowerCase().startsWith('release') || s === ghItem.tag_name;
        const cleanName = ghItem.name && !isReleaseTag(ghItem.name) ? ghItem.name : ghItem.repo;

        normalizedPlugins.push({
          id: `gh-${ghItem.user}-${ghItem.repo}`,
          name: cleanName,
          author: ghItem.user || ghItem.owner || 'GitHub User',
          type: ghItem.type || 'GitHubプラグイン',
          description: ghItem.description || '',
          url: `https://github.com/${ghItem.user}/${ghItem.repo}`,
          links: [{ name: 'GitHub Repo', url: `https://github.com/${ghItem.user}/${ghItem.repo}` }],
          isGithub: true,
          githubUser: ghItem.user,
          githubRepo: ghItem.repo,
          version: ghItem.latest_tag || ghItem.tag_name || '',
          updatedAt: ghItem.updated_at || ghItem.published_at || ghItem.created_at || '',
          publishedAt: ghItem.created_at || ghItem.published_at || '',
          isEnabled: true,
          license: ghItem.license || '',
          tags: Array.isArray(ghItem.tags) ? ghItem.tags : ['GitHub'],
          extraGhData: ghItem
        });
      }
    }
  } else if (prevDb && Array.isArray(prevDb.plugins)) {
    console.warn('github/list failed; restoring previous gh-* plugins.');
    for (const p of prevDb.plugins) {
      if (!p.isExternalSource && p.githubUser && p.githubRepo) {
        const exists = normalizedPlugins.some(
          x => x.githubUser?.toLowerCase() === p.githubUser.toLowerCase() && x.githubRepo?.toLowerCase() === p.githubRepo.toLowerCase()
        );
        if (!exists) normalizedPlugins.push(p);
      }
    }
  }

  // Generate sets for deduplication
  const existingGithubKeys = new Set();
  const existingBoothItemIds = new Set();
  const existingUrls = new Set();

  for (const p of normalizedPlugins) {
    if (p.githubUser && p.githubRepo) {
      existingGithubKeys.add(`${p.githubUser.toLowerCase()}/${p.githubRepo.toLowerCase()}`);
    }
    if (p.url) existingUrls.add(p.url.toLowerCase().split('?')[0].replace(/\/$/, ''));
    for (const l of p.links || []) {
      if (l.url) existingUrls.add(l.url.toLowerCase().split('?')[0].replace(/\/$/, ''));
    }

    const boothId = extractBoothItemId(p.url);
    if (boothId) existingBoothItemIds.add(boothId);
    for (const l of p.links || []) {
      const bId = extractBoothItemId(l.url);
      if (bId) existingBoothItemIds.add(bId);
    }
  }

  // 3. Search GitHub API for unlisted YMM4 plugins - STRICTLY topic:ymm4-plugin ONLY (with pagination & .ymme/.dll release check)
  console.log('Searching GitHub API for unlisted YMM4 plugins (strictly topic:ymm4-plugin)...');
  let ghSearchSuccess = false;
  const ghCandidates = [];
  try {
    const maxPages = 5;
    const perPage = 100;

    for (let page = 1; page <= maxPages; page++) {
      const searchUrl = `https://api.github.com/search/repositories?q=topic:ymm4-plugin&sort=updated&order=desc&per_page=${perPage}&page=${page}`;
      const ghRes = await fetchWithRetry(searchUrl, { headers: buildGithubHeaders() }, { retries: 2, timeoutMs: 12000, label: `GitHub Search page ${page}` });

      if (!ghRes || !ghRes.ok) {
        console.warn(`GitHub search page ${page} failed with status ${ghRes?.status}`);
        break;
      }

      const data = await ghRes.json();
      if (!data || !Array.isArray(data.items)) break;

      ghSearchSuccess = true;
      for (const item of data.items) {
        if (!item.owner || !item.name) continue;
        const ownerLogin = item.owner.login.toLowerCase();
        if (ownerLogin === 'manju-summoner') continue;

        // STRICT REQUIREMENT: Topic MUST contain 'ymm4-plugin' (never match by name/description)
        const itemTopics = Array.isArray(item.topics) ? item.topics : [];
        const hasYmm4PluginTopic = itemTopics.some((t) => t.toLowerCase() === 'ymm4-plugin');
        if (!hasYmm4PluginTopic) continue;

        const key = `${ownerLogin}/${item.name.toLowerCase()}`;
        const htmlUrl = (item.html_url || `https://github.com/${item.owner.login}/${item.name}`).toLowerCase();

        if (existingGithubKeys.has(key) || existingUrls.has(htmlUrl)) continue;

        existingGithubKeys.add(key);
        existingUrls.add(htmlUrl);
        ghCandidates.push({ item, itemTopics, key });
      }

      if (data.items.length < perPage) break;
      await sleep(500);
    }

    // Verify that each candidate's release assets contain .ymme or .dll (including inside .zip)
    const ghCheckLimit = 4;
    for (let i = 0; i < ghCandidates.length; i += ghCheckLimit) {
      const chunk = ghCandidates.slice(i, i + ghCheckLimit);
      await Promise.all(chunk.map(async ({ item, itemTopics, key }) => {
        const check = await hasValidYmm4ReleaseAssets(item.owner.login, item.name);
        if (!check.ok) {
          // API error (e.g. rate limit): preserve only if it was already in previous DB
          const prev = prevPluginMap.get(`gh:${key}`);
          if (prev) {
            normalizedPlugins.push(prev);
          }
          return;
        }
        if (!check.valid) {
          console.log(`[Skip GitHub] No .ymme or .dll found in releases: ${item.owner.login}/${item.name}`);
          return;
        }

        const pluginType = mapTopicsToCategory(itemTopics);
        normalizedPlugins.push({
          id: `ext-gh-${item.id || `${item.owner.login}-${item.name}`}`,
          name: item.name,
          author: item.owner.login,
          type: pluginType,
          description: item.description || 'GitHubで公開されているYMM4プラグインです。',
          url: item.html_url,
          links: [{ name: 'GitHub Repo', url: item.html_url }],
          isGithub: true,
          githubUser: item.owner.login,
          githubRepo: item.name,
          version: check.latestTag || item.default_branch || 'main',
          updatedAt: item.updated_at || '',
          publishedAt: item.created_at || '',
          isEnabled: true,
          license: item.license?.spdx_id || item.license?.name || '',
          tags: itemTopics.length > 0 ? itemTopics : ['ymm4-plugin', 'GitHub', '外部検索'],
          isExternalSource: true,
          sourceName: 'GitHub'
        });
      }));
    }
  } catch (err) {
    console.warn('Failed GitHub topic search in build:', err.message);
  }

  if (!ghSearchSuccess && prevDb && Array.isArray(prevDb.plugins)) {
    console.warn('GitHub search failed; restoring previous external GitHub plugins.');
    for (const p of prevDb.plugins) {
      if (p.isExternalSource && p.sourceName === 'GitHub') {
        const key = p.githubUser && p.githubRepo ? `${p.githubUser.toLowerCase()}/${p.githubRepo.toLowerCase()}` : null;
        const cleanUrl = p.url ? p.url.toLowerCase().split('?')[0].replace(/\/$/, '') : null;
        if ((key && existingGithubKeys.has(key)) || (cleanUrl && existingUrls.has(cleanUrl))) continue;
        if (key) existingGithubKeys.add(key);
        if (cleanUrl) existingUrls.add(cleanUrl);
        normalizedPlugins.push(p);
      }
    }
  }

  // 4. BOOTH Scraping & Extraction Helper
  async function fetchBoothHtml(targetUrl) {
    try {
      const direct = await fetchWithRetry(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
        }
      }, { retries: 1, timeoutMs: 10000, backoffMs: 800, label: `BOOTH direct ${targetUrl}` });
      if (direct && direct.ok) {
        const text = await direct.text();
        if (text && (text.includes('booth.pm') || text.includes('item-card'))) return text;
      }
    } catch (e) {}

    const proxies = [
      `https://corsproxy.org/?${encodeURIComponent(targetUrl)}`,
      `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`,
      `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`
    ];
    for (const proxy of proxies) {
      try {
        const pRes = await fetchWithRetry(proxy, {}, { retries: 1, timeoutMs: 10000, backoffMs: 800, label: `BOOTH proxy` });
        if (pRes && pRes.ok) {
          const text = await pRes.text();
          if (text && (text.includes('booth.pm') || text.includes('item-card'))) return text;
        }
      } catch (e) {}
    }
    return null;
  }

  function parseBoothPriceFromHtml(html) {
    if (!html) return null;
    // JSON-LD parse
    const jsonLdMatches = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    if (jsonLdMatches) {
      for (const match of jsonLdMatches) {
        try {
          const jsonText = match.replace(/<script[^>]*>/i, '').replace(/<\/script>/i, '').trim();
          const data = JSON.parse(jsonText);
          const offers = data.offers || (Array.isArray(data) ? data.find(x => x.offers)?.offers : null);
          if (offers) {
            const price = Array.isArray(offers) ? offers[0].price : offers.price;
            if (price !== undefined && price !== null && price !== '') {
              const num = parseInt(String(price).replace(/[^\d]/g, ''), 10);
              if (!isNaN(num)) return num === 0 ? '無料' : `¥ ${num.toLocaleString()}`;
            }
          }
        } catch (e) {}
      }
    }

    const $ = cheerio.load(html);
    const metaPrice = $('meta[property="product:price:amount"]').attr('content') || $('meta[property="og:price:amount"]').attr('content');
    if (metaPrice) {
      const num = parseInt(metaPrice.replace(/[^\d]/g, ''), 10);
      if (!isNaN(num)) return num === 0 ? '無料' : `¥ ${num.toLocaleString()}`;
    }

    let minPrice = Infinity;
    $('.price, .item-price, .variation-price, [itemprop="price"], .item-card__price').each((_, el) => {
      const text = $(el).text().replace(/[^\d]/g, '');
      const num = parseInt(text, 10);
      if (!isNaN(num) && num < minPrice) minPrice = num;
    });

    if (minPrice !== Infinity) {
      return minPrice === 0 ? '無料' : `¥ ${minPrice.toLocaleString()}`;
    }
    return null;
  }

  let boothScrapeSuccess = false;
  try {
    const boothTagUrls = [
      'https://booth.pm/ja/items?tags%5B%5D=YMM4Plugin',
      'https://booth.pm/ja/items?tags%5B%5D=ymm4-plugin'
    ];
    const seenPageItemIds = new Set();

    for (const baseBoothUrl of boothTagUrls) {
      for (let page = 1; page <= 3; page++) {
        const boothUrl = page === 1 ? baseBoothUrl : `${baseBoothUrl}&page=${page}`;
        console.log(`Scraping BOOTH: ${boothUrl}`);
        const html = await fetchBoothHtml(boothUrl);
        if (!html) break;

        boothScrapeSuccess = true;
        const $ = cheerio.load(html);
        const cards = $('.item-card, li.l-card, .js-item-card, [data-product-id]');
        if (cards.length === 0) break;

        let newInPage = 0;
        cards.each((idx, el) => {
          const linkEl = $(el).find('a[href*="/items/"]');
          let href = linkEl.attr('href') || '';
          if (href && !href.startsWith('http')) href = `https://booth.pm${href}`;

          const dataBrand = $(el).attr('data-product-brand');
          const dataName = $(el).attr('data-product-name');
          const titleEl = $(el).find('.item-card__title, .item-card__name, .title');
          const shopEl = $(el).find('.item-card__shop-name-text, .item-card__shop-name, .item-card__author, .shop-name');

          let author = shopEl.text().trim() || dataBrand?.trim() || '';
          if (!author || author === 'BOOTH' || author === 'BOOTHショップ') {
            const subMatch = href.match(/https?:\/\/([a-zA-Z0-9_-]+)\.booth\.pm/i);
            if (subMatch && !['booth', 'ja', 'www'].includes(subMatch[1])) {
              author = subMatch[1];
            }
          }
          if (!author) author = 'BOOTHショップ';
          if (author.toLowerCase().includes('manju-summoner') || author.includes('饅頭遣い')) return;

          const name = titleEl.text().trim() || dataName?.trim();
          const priceAttr = $(el).attr('data-product-price');
          const priceEl = $(el).find('.item-card__price, .price, .item-price');
          let rawPrice = undefined;
          if (priceAttr !== undefined && priceAttr !== null && priceAttr !== '') {
            const num = parseInt(String(priceAttr).replace(/[^\d]/g, ''), 10);
            if (!isNaN(num)) rawPrice = num === 0 ? '無料' : `¥ ${num.toLocaleString()}`;
          }
          if (!rawPrice && priceEl.length > 0) {
            const textPrice = priceEl.text().trim();
            const num = parseInt(textPrice.replace(/[^\d]/g, ''), 10);
            if (!isNaN(num)) rawPrice = num === 0 ? '無料' : `¥ ${num.toLocaleString()}`;
          }

          const cleanHref = href.split('?')[0].toLowerCase().replace(/\/$/, '');
          const boothId = extractBoothItemId(cleanHref);
          if (boothId) {
            if (seenPageItemIds.has(boothId)) return;
            seenPageItemIds.add(boothId);
            newInPage++;
          }

          const isDuplicate = existingUrls.has(cleanHref) || (boothId ? existingBoothItemIds.has(boothId) : false);

          if (name && cleanHref && !isDuplicate) {
            existingUrls.add(cleanHref);
            if (boothId) existingBoothItemIds.add(boothId);
            normalizedPlugins.push({
              id: `ext-booth-${boothId || Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
              name: name,
              author: author,
              type: 'Booth自動取得',
              description: `BOOTHで出品されているYMM4関連作品です。${rawPrice ? ` (価格: ${rawPrice})` : ''}`,
              price: rawPrice || undefined,
              url: href,
              links: [{ name: 'BOOTH 商品ページ', url: href }],
              isGithub: false,
              githubUser: null,
              githubRepo: null,
              isEnabled: true,
              tags: ['YMM4Plugin', 'BOOTH', '外部検索'],
              isExternalSource: true,
              sourceName: 'BOOTH'
            });
          }
        });

        if (newInPage === 0) break;
        await sleep(500);
      }
    }
  } catch (err) {
    console.warn('Failed BOOTH scrape in build:', err.message);
  }

  if (!boothScrapeSuccess && prevDb && Array.isArray(prevDb.plugins)) {
    console.warn('BOOTH scrape failed; restoring previous external BOOTH plugins.');
    for (const p of prevDb.plugins) {
      if (p.isExternalSource && p.sourceName === 'BOOTH') {
        const cleanUrl = p.url ? p.url.split('?')[0].toLowerCase().replace(/\/$/, '') : '';
        const boothId = extractBoothItemId(cleanUrl);
        if ((cleanUrl && existingUrls.has(cleanUrl)) || (boothId && existingBoothItemIds.has(boothId))) continue;
        if (cleanUrl) existingUrls.add(cleanUrl);
        if (boothId) existingBoothItemIds.add(boothId);
        normalizedPlugins.push(p);
      }
    }
  }

  console.log('Fetching BOOTH prices for existing BOOTH links without cached price...');
  const pluginsToFetch = normalizedPlugins.filter(p => (!p.price || p.price === '¥ 0' || p.price === '¥ NaN') && (p.url?.includes('booth.pm') || p.links?.some(l => l.url?.includes('booth.pm'))));

  const limit = 3;
  for (let i = 0; i < pluginsToFetch.length; i += limit) {
    const chunk = pluginsToFetch.slice(i, i + limit);
    await Promise.all(chunk.map(async (p) => {
      let boothUrl = p.url?.includes('booth.pm') ? p.url : p.links.find(x => x.url?.includes('booth.pm'))?.url;
      if (!boothUrl) return;
      try {
        const bHtml = await fetchBoothHtml(boothUrl);
        if (bHtml) {
          const extractedPrice = parseBoothPriceFromHtml(bHtml);
          if (extractedPrice) {
            p.price = extractedPrice;
          }
        }
      } catch (e) {}
    }));
    if (i + limit < pluginsToFetch.length) {
      await sleep(400);
    }
  }

  const publicDir = path.resolve('public');
  if (!fs.existsSync(publicDir)) {
    fs.mkdirSync(publicDir, { recursive: true });
  }
  const dataDir = path.resolve('data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const isVersionLike = (s) => !s || /^v?\d+(\.\d+)*/i.test(String(s).trim()) || /^【?v?\d+/i.test(String(s).trim()) || String(s).toLowerCase().startsWith('release') || s === '無題プラグイン';
  const cleanPlugins = normalizedPlugins.map(p => {
    if (isVersionLike(p.name)) {
      const clean = p.githubRepo || (p.extraGhData && p.extraGhData.repo) || p.name;
      return { ...p, name: clean };
    }
    return p;
  });

  if (cleanPlugins.length === 0) {
    throw new Error('Aborting write: 0 plugins resolved and no previous database available.');
  }

  const outputData = {
    success: true,
    timestamp: new Date().toISOString(),
    ymm4Version: ymm4Version,
    plugins: cleanPlugins
  };
  const jsonContent = JSON.stringify(outputData, null, 2);
  fs.writeFileSync(path.join(publicDir, 'plugins-data.json'), jsonContent, 'utf-8');
  fs.writeFileSync(path.join(dataDir, 'plugins-db.json'), jsonContent, 'utf-8');
  console.log(`Successfully saved database with ${cleanPlugins.length} plugins to public/plugins-data.json and data/plugins-db.json.`);
}

main().catch(err => {
  console.error('Error generating plugins data:', err);
  process.exitCode = 1;
});
