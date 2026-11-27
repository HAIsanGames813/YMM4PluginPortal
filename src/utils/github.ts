import { fetchViaCorsProxies, fetchWithTimeout } from './fetchWithFallback';

export function parseGithubRepo(urlStr: string): { user: string; repo: string } | null {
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

export async function fetchGithubReadme(user: string, repo: string): Promise<string | null> {
  if (!user || !repo) return null;

  // 1. Primary: Use Server Backend Cache & Storage Endpoint
  // This automatically saves to data/readmes/${user}__${repo}.md on the server and bypasses rate limits
  try {
    const serverRes = await fetchWithTimeout(`/api/ymm4/readme/${encodeURIComponent(user)}/${encodeURIComponent(repo)}`, {}, 6000);
    if (serverRes.ok) {
      const text = await serverRes.text();
      if (text && text.trim().length > 0 && !text.startsWith('# 読み込みエラー') && !text.startsWith('# READMEが見つかりませんでした')) {
        return text;
      }
    }
  } catch (err) {
    console.warn('[README] Backend README endpoint unreachable, falling back to direct fetch:', err);
  }

  // 2. Direct Raw URLs (No rate limits on raw.githubusercontent.com)
  const candidateUrls = [
    `https://raw.githubusercontent.com/${user}/${repo}/HEAD/README.md`,
    `https://raw.githubusercontent.com/${user}/${repo}/HEAD/README.ja.md`,
    `https://raw.githubusercontent.com/${user}/${repo}/HEAD/readme.md`,
    `https://raw.githubusercontent.com/${user}/${repo}/main/README.md`,
    `https://raw.githubusercontent.com/${user}/${repo}/master/README.md`
  ];

  for (const url of candidateUrls) {
    try {
      const res = await fetchWithTimeout(url, {}, 5000);
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().length > 0 && !text.includes('404: Not Found')) {
          return text;
        }
      }
    } catch {
      // Continue next candidate
    }
  }

  // 3. Fallback via CORS proxies if direct raw is blocked
  for (const url of candidateUrls.slice(0, 2)) {
    try {
      const res = await fetchViaCorsProxies(url, {
        timeoutMs: 6000,
        skipDirect: true,
        raceProxies: true,
        validate: async (r) => {
          const t = await r.text();
          return Boolean(t && t.trim().length > 0 && !t.includes('404: Not Found'));
        }
      });
      if (res) {
        const text = await res.text();
        if (text && text.trim().length > 0 && !text.includes('404: Not Found')) {
          return text;
        }
      }
    } catch {
      // try next
    }
  }

  // 4. Last resort: GitHub REST API
  try {
    const apiRes = await fetchWithTimeout(`https://api.github.com/repos/${user}/${repo}/readme`, {
      headers: { 'Accept': 'application/vnd.github+json' }
    }, 6000);
    if (apiRes.ok) {
      const data = await apiRes.json();
      if (data.download_url) {
        const rawRes = await fetchWithTimeout(data.download_url, {}, 6000);
        if (rawRes.ok) {
          const text = await rawRes.text();
          if (text && text.trim().length > 0) return text;
        }
      }
    }
  } catch {
    // API fail
  }

  return null;
}
