import { YMM4Plugin } from '../types';
import { fetchWithTimeout } from './fetchWithFallback';

export function mapTopicsToCategory(topics: string[] = []): string {
  if (!topics || topics.length === 0) return 'その他';
  const lower = topics.map((t) => t.toLowerCase().trim());
  const categories: string[] = [];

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

  const unique = Array.from(new Set(categories));
  return unique.length > 0 ? unique.join('、') : 'その他';
}

async function hasDirectYmm4BinaryRelease(owner: string, repo: string): Promise<{ valid: boolean; latestTag?: string }> {
  try {
    const res = await fetchWithTimeout(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=3`,
      { headers: { 'Accept': 'application/vnd.github+json' } },
      6000
    );
    if (!res.ok) return { valid: false };
    const releases = await res.json();
    if (!Array.isArray(releases) || releases.length === 0) return { valid: false };

    const latestTag = releases[0]?.tag_name || undefined;
    for (const rel of releases) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      for (const asset of assets) {
        if (asset.name && /\.(ymme|dll)$/i.test(asset.name)) {
          return { valid: true, latestTag };
        }
      }
    }
    return { valid: false, latestTag };
  } catch {
    return { valid: false };
  }
}

export async function fetchExternalPlugins(
  existingPlugins: YMM4Plugin[],
  onBatch?: (batch: YMM4Plugin[]) => void
): Promise<YMM4Plugin[]> {
  // 1. Try server backend API /api/external-plugins
  try {
    const apiRes = await fetchWithTimeout('./api/external-plugins', {}, 5000);
    const contentType = apiRes.headers.get('content-type');
    if (apiRes.ok && contentType && contentType.includes('application/json')) {
      const data = await apiRes.json();
      if (data && data.success && Array.isArray(data.plugins)) {
        if (onBatch && data.plugins.length > 0) onBatch(data.plugins);
        return data.plugins;
      }
    }
  } catch {
    // Backend unavailable (static hosting), fall back to direct GitHub search
  }

  // 2. Fallback for static hosting: search GitHub topic:ymm4-plugin and verify .ymme/.dll assets
  try {
    const existingKeys = new Set(
      existingPlugins
        .filter((p) => p.githubUser && p.githubRepo)
        .map((p) => `${p.githubUser!.toLowerCase()}/${p.githubRepo!.toLowerCase()}`)
    );

    const ghRes = await fetchWithTimeout(
      'https://api.github.com/search/repositories?q=topic:ymm4-plugin&sort=updated&order=desc&per_page=30',
      { headers: { 'Accept': 'application/vnd.github+json' } },
      7000
    );
    if (!ghRes.ok) return [];

    const data = await ghRes.json();
    if (!data || !Array.isArray(data.items)) return [];

    const candidates = data.items.filter((item: any) => {
      if (!item.owner || !item.name) return false;
      const ownerLogin = String(item.owner.login).toLowerCase();
      if (ownerLogin === 'manju-summoner') return false;
      const topics: string[] = Array.isArray(item.topics) ? item.topics : [];
      if (!topics.some((t) => t.toLowerCase() === 'ymm4-plugin')) return false;
      return !existingKeys.has(`${ownerLogin}/${String(item.name).toLowerCase()}`);
    });

    const results: YMM4Plugin[] = [];
    const checkLimit = 4;
    for (let i = 0; i < candidates.length; i += checkLimit) {
      const chunk = candidates.slice(i, i + checkLimit);
      const chunkResults: YMM4Plugin[] = [];
      await Promise.all(
        chunk.map(async (item: any) => {
          const check = await hasDirectYmm4BinaryRelease(item.owner.login, item.name);
          if (!check.valid) return;
          const itemTopics: string[] = Array.isArray(item.topics) ? item.topics : [];
          const plugin: YMM4Plugin = {
            id: `ext-gh-${item.id || `${item.owner.login}-${item.name}`}`,
            name: item.name,
            author: item.owner.login,
            type: mapTopicsToCategory(itemTopics),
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
          };
          results.push(plugin);
          chunkResults.push(plugin);
        })
      );
      if (onBatch && chunkResults.length > 0) {
        onBatch(chunkResults);
      }
    }

    return results;
  } catch {
    return [];
  }
}
