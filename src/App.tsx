import React, { useState, useEffect, useMemo, useDeferredValue } from 'react';
import yaml from 'yaml';
import { Navbar } from './components/Navbar';
import { SideDrawer } from './components/SideDrawer';
import { PluginCard } from './components/PluginCard';
import { VersionModal } from './components/VersionModal';
import { PluginDetailModal } from './components/PluginDetailModal';
import { InfoModal } from './components/InfoModal';
import { BatchDownloadBar } from './components/BatchDownloadBar';
import { BatchDownloadModal } from './components/BatchDownloadModal';
import { PaginationControls } from './components/PaginationControls';
import { YMM4Plugin, ThemeMode, FilterState, PageSize } from './types';
import { getStoredTheme, applyTheme } from './utils/theme';
import { parseGithubRepo } from './utils/github';
import { fetchExternalPlugins } from './utils/externalSearch';
import { fetchViaCorsProxies, fetchWithTimeout } from './utils/fetchWithFallback';
import { SITE_VERSION } from './config/version';
import { getSiteNameFromUrl } from './utils/site';
import { getPluginNumericPrice } from './utils/price';
import { getPluginUpdatedEffectiveTime, getPluginPublishedEffectiveTime } from './utils/date';
import { RefreshCw, AlertCircle, Package, Info, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, SlidersHorizontal, ExternalLink } from 'lucide-react';

function buildManjuPlugins(yamlRawData: any, githubList: any[]): YMM4Plugin[] {
  const ghMap = new Map<string, any>();
  if (Array.isArray(githubList)) {
    for (const item of githubList) {
      if (item.user && item.repo) {
        ghMap.set(`${item.user.toLowerCase()}/${item.repo.toLowerCase()}`, item);
      } else if (item.full_name) {
        ghMap.set(item.full_name.toLowerCase(), item);
      }
    }
  }

  let rawPluginsList: any[] = [];
  if (Array.isArray(yamlRawData)) {
    rawPluginsList = yamlRawData;
  } else if (yamlRawData && typeof yamlRawData === 'object') {
    if (Array.isArray(yamlRawData.plugins)) {
      rawPluginsList = yamlRawData.plugins;
    } else {
      rawPluginsList = Object.values(yamlRawData);
    }
  }

  const normalizedPlugins: YMM4Plugin[] = rawPluginsList.map((item: any, idx: number) => {
    const id = item.id || `plugin-${idx}-${Date.now()}`;
    const name = item.name || item.title || item.plugin_name || '無題プラグイン';
    const author = item.author || item.creator || item.user || '不明';
    const type = item.type || item.category || 'その他';
    const description = item.description || item.desc || item.summary || '';
    const url = item.url || item.website || item.homepage || '';

    let links: any[] = [];
    if (Array.isArray(item.links)) {
      links = item.links;
    } else if (typeof item.links === 'object' && item.links !== null) {
      links = Object.entries(item.links).map(([key, val]) => ({ name: key, url: val }));
    } else if (typeof item.links === 'string') {
      links = [item.links];
    }

    let ghInfo: { user: string; repo: string } | null = parseGithubRepo(url);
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

    return {
      id: String(id),
      name: String(name),
      author: String(author),
      type: String(type),
      description: String(description),
      url: url ? String(url) : '',
      links: links.map(l => typeof l === 'string' ? { name: '', url: l } : { name: l.name || '', url: l.url || l.href || '#' }),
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
  });

  for (const ghItem of githubList) {
    if (!ghItem.user || !ghItem.repo) continue;
    const exists = normalizedPlugins.some(
      p => p.githubUser?.toLowerCase() === ghItem.user.toLowerCase() && p.githubRepo?.toLowerCase() === ghItem.repo.toLowerCase()
    );
    if (!exists) {
      const isReleaseTag = (s?: string) => !s || /^v?\d+(\.\d+)*/i.test(String(s).trim()) || /^【?v?\d+/i.test(String(s).trim()) || String(s).toLowerCase().startsWith('release') || s === ghItem.tag_name;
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

  return normalizedPlugins;
}

async function fetchDirectYmm4PluginsProgressive(
  onPartial?: (plugins: YMM4Plugin[]) => void
): Promise<YMM4Plugin[]> {
  let yamlRawData: any = null;
  let githubList: any[] = [];
  let yamlDone = false;
  let ghDone = false;

  // 両方揃ってからemit（updatedAtが正しく入るようにするため）
  // 片方がタイムアウト・失敗した場合は揃った分でemit
  const tryEmitWhenBothReady = () => {
    if (!yamlDone || !ghDone) return; // まだ両方来ていない
    const built = buildManjuPlugins(yamlRawData, githubList);
    if (built.length > 0 && onPartial) {
      onPartial(built);
    }
  };

  // 片方だけ来た場合の緊急emit（もう片方がタイムアウトしたとき）
  const emitPartial = () => {
    const built = buildManjuPlugins(yamlRawData, githubList);
    if (built.length > 0 && onPartial) {
      onPartial(built);
    }
    return built;
  };

  const ymlPromise = fetchViaCorsProxies('https://manjubox.net/ymm4plugins.yml', {
    timeoutMs: 12000,
    skipDirect: true,
    raceProxies: true,
    validate: async (res) => {
      const text = await res.text();
      const trimmed = text.trim().toLowerCase();
      return trimmed.length > 0 && !trimmed.startsWith('<!doctype') && !trimmed.startsWith('<html');
    }
  }).then(async (ymlRes) => {
    if (ymlRes && ymlRes.ok) {
      const text = await ymlRes.text();
      try {
        yamlRawData = yaml.parse(text);
      } catch (e) {
        console.error('YAML parse error:', e);
      }
    }
    yamlDone = true;
    tryEmitWhenBothReady();
  }).catch(() => {
    yamlDone = true;
    tryEmitWhenBothReady();
  });

  const ghPromise = fetchViaCorsProxies('https://manjubox.net/api/ymm4plugins/github/list', {
    timeoutMs: 12000,
    skipDirect: true,
    raceProxies: true,
    validate: async (res) => {
      try {
        const data = await res.json();
        return Array.isArray(data);
      } catch {
        return false;
      }
    }
  }).then(async (ghListRes) => {
    if (ghListRes && ghListRes.ok) {
      try {
        const parsed = await ghListRes.json();
        if (Array.isArray(parsed)) {
          githubList = parsed;
        }
      } catch (e) {
        console.error('GitHub list JSON parse error:', e);
      }
    }
    ghDone = true;
    tryEmitWhenBothReady();
  }).catch(() => {
    ghDone = true;
    tryEmitWhenBothReady();
  });

  // 5秒後にどちらかしか来ていなくても緊急emit（UX担保）
  const fallbackTimer = new Promise<void>((resolve) => setTimeout(() => {
    if (!yamlDone || !ghDone) {
      emitPartial(); // 揃っていない分だけでも表示
    }
    resolve();
  }, 5000));

  await Promise.race([Promise.all([ymlPromise, ghPromise]), fallbackTimer]);
  await Promise.all([ymlPromise, ghPromise]); // 残りを待つ（バックグラウンド）
  return buildManjuPlugins(yamlRawData, githubList);
}

export default function App() {
  const [plugins, setPlugins] = useState<YMM4Plugin[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isStreamingMore, setIsStreamingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  // Theme Mode State (3-way: light, dark, system)
  const [themeMode, setThemeMode] = useState<ThemeMode>(getStoredTheme);

  // Side Drawer State
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);

  // Helper function to split composite category string
  const getPluginCategories = (typeStr?: string): string[] => {
    if (!typeStr || !typeStr.trim()) return ['その他'];
    const parts = typeStr
      .split(/[、、,／/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const cleaned: string[] = [];
    for (const p of parts) {
      if (
        p === 'BOOTHアイテム' ||
        p === 'BOOTH自動検知' ||
        p === 'Booth自動検知' ||
        p === 'BOOTH自動取得' ||
        p === 'Booth自動取得' ||
        p === 'GitHub自動検知' ||
        p === 'Github自動検知' ||
        p === 'GitHub自動取得' ||
        p === 'Github自動取得'
      ) {
        continue;
      }
      cleaned.push(p);
    }
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : ['その他'];
  };

  // Filter & Search State
  const [filterState, setFilterState] = useState<FilterState>({
    searchQuery: '',
    selectedTypes: [],
    selectedHosts: [],
    hostFilter: 'all',
    statusFilter: 'all',
    sortBy: 'updatedAt',
    sortOrder: 'desc',
    pageSize: 20,
    currentPage: 1,
    batchDownloadMode: 'zip',
    githubExternalMode: 'hide',
    boothExternalMode: 'hide'
  });

  // YMM4 Latest Version State from RSS
  const [ymm4Version, setYmm4Version] = useState<string>('取得中...');

  const loadYmm4Version = async (forceFresh: boolean = false) => {
    let resolvedFromCache = false;
    const VERSION_CACHE_KEY = 'ymm4_version_cache_v1';

    // 1. Show cached version from browser localStorage quickly if available
    if (!forceFresh) {
      try {
        const cachedVer = localStorage.getItem(VERSION_CACHE_KEY);
        if (cachedVer && cachedVer !== '不明') {
          setYmm4Version(cachedVer);
          resolvedFromCache = true;
        }
      } catch {
        // ignore storage error
      }
    }

    // 2. Try local Express API route if running on Node server
    try {
      const res = await fetchWithTimeout('/api/ymm4/latest-version', {}, 4000);
      if (res.ok) {
        const data = await res.json();
        if (data && data.success && data.version && data.version !== '不明') {
          setYmm4Version(data.version);
          try { localStorage.setItem(VERSION_CACHE_KEY, data.version); } catch {}
          resolvedFromCache = true;
        }
      }
    } catch (e) {
      // Local Express API route unavailable
    }

    // 3. Always check ManjuBox RSS as highest-priority source when a visitor opens or refreshes the site
    try {
      const res = await fetchViaCorsProxies('https://manjubox.net/rss.xml', {
        timeoutMs: 12000,
        skipDirect: true,
        raceProxies: true,
        validate: async (r) => {
          const txt = await r.text();
          return txt.includes('<rss') || txt.includes('<feed') || txt.includes('<item');
        }
      });
      if (res && res.ok) {
        const xmlText = await res.text();
        const match = xmlText.match(/ゆっくりMovieMaker\s+(?:v|ver\.?)?\s*([4-9]\.\d+(?:\.\d+)?(?:\.\d+)?)/i) || xmlText.match(/v?4\.\d+(?:\.\d+)?(?:\.\d+)?/i);
        if (match) {
          let ver = match[1] || match[0];
          if (!ver.toLowerCase().startsWith('v')) ver = 'v' + ver;
          setYmm4Version(ver);
          try { localStorage.setItem(VERSION_CACHE_KEY, ver); } catch {}
          return;
        }
      }
    } catch (e) {
      // RSS proxy fallback failed
    }

    if (!resolvedFromCache) {
      setYmm4Version('不明');
    }
  };

  useEffect(() => {
    loadYmm4Version(false);
  }, []);

  // Selected Plugins for Batch Download
  const [selectedPluginIds, setSelectedPluginIds] = useState<Set<string>>(new Set());

  // Modal States
  const [versionModalPlugin, setVersionModalPlugin] = useState<YMM4Plugin | null>(null);
  const [detailModalPlugin, setDetailModalPlugin] = useState<YMM4Plugin | null>(null);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState<boolean>(false);
  const [isInfoModalOpen, setIsInfoModalOpen] = useState<boolean>(false);

  // Apply Theme Mode change
  const handleThemeChange = (mode: ThemeMode) => {
    setThemeMode(mode);
    applyTheme(mode);
  };

  useEffect(() => {
    applyTheme(themeMode);
  }, []);

  // Fetch Plugins Data (ManjuBox API highest priority, no data files stored in site folder)
  const PLUGINS_CACHE_KEY = 'ymm4_plugins_cache_v1';

  const loadPlugins = async (forceFresh: boolean = false) => {
    setIsLoading(true);
    setError(null);
    let hasShownAny = false;
    let needsClearOnFirstMerge = forceFresh;
    if (forceFresh) {
      loadYmm4Version(true);
    }

    const isVersionString = (s?: string) => !s || /^v?\d+(\.\d+)*/i.test(String(s).trim()) || /^【?v?\d+/i.test(String(s).trim()) || String(s).toLowerCase().startsWith('release') || s === '無題プラグイン' || s === 'Link';
    const cleanPluginList = (list: YMM4Plugin[]) => list.map(p => {
      if (isVersionString(p.name)) {
        return { ...p, name: p.githubRepo || (p.extraGhData && p.extraGhData.repo) || p.name };
      }
      return p;
    });

    const saveToBrowserCache = (list: YMM4Plugin[], ts: string) => {
      try {
        localStorage.setItem(PLUGINS_CACHE_KEY, JSON.stringify({ timestamp: ts, plugins: list }));
      } catch {
        // ignore quota error
      }
    };

    const getItemKey = (p: YMM4Plugin) => {
      if (p.githubUser && p.githubRepo) return `gh:${p.githubUser.toLowerCase()}/${p.githubRepo.toLowerCase()}`;
      if (p.url) return `url:${p.url.split('?')[0].toLowerCase().replace(/\/$/, '')}`;
      return `id:${p.id}`;
    };

    const mergeAndSetPlugins = (incoming: YMM4Plugin[], ts?: string) => {
      const cleaned = cleanPluginList(incoming);
      if (cleaned.length === 0) return;

      hasShownAny = true;
      setIsLoading(false);
      setError(null);
      const effectiveTs = ts || new Date().toISOString();
      const shouldReset = needsClearOnFirstMerge;
      needsClearOnFirstMerge = false;

      setPlugins((current) => {
        const mergedMap = new Map<string, YMM4Plugin>();
        if (!shouldReset) {
          for (const p of current) {
            mergedMap.set(getItemKey(p), p);
          }
        }

        for (const p of cleaned) {
          const key = getItemKey(p);
          const existing = mergedMap.get(key);
          if (existing) {
            let bestName = p.name;
            if (isVersionString(bestName)) {
              bestName = !isVersionString(existing.name) ? existing.name : (p.githubRepo || existing.githubRepo || p.name);
            }

            mergedMap.set(key, {
              ...existing,
              ...p,
              name: bestName,
              isExternalSource: p.isExternalSource ?? false,
              price: p.price || existing.price,
              description: p.description || existing.description,
              version: p.version || existing.version,
              updatedAt: p.updatedAt || existing.updatedAt,
              publishedAt: p.publishedAt || existing.publishedAt,
              extraGhData: p.extraGhData || existing.extraGhData
            });
          } else {
            mergedMap.set(key, p);
          }
        }

        const merged = Array.from(mergedMap.values());
        saveToBrowserCache(merged, effectiveTs);
        return merged;
      });
      setLastUpdated(effectiveTs);
    };

    try {
      // 1. Show browser localStorage cache immediately if not forceFresh (instant first paint)
      if (!forceFresh) {
        try {
          const cachedRaw = localStorage.getItem(PLUGINS_CACHE_KEY);
          if (cachedRaw) {
            const cached = JSON.parse(cachedRaw);
            if (cached && Array.isArray(cached.plugins) && cached.plugins.length > 0) {
              mergeAndSetPlugins(cached.plugins, cached.timestamp);
            }
          }
        } catch {
          // ignore cache parse error
        }
      }

      // 2. Race/run scheduled static JSON (updated every 15m), local Express API, and live ManjuBox API in parallel
      const staticPromise = fetchWithTimeout(`./plugins-data.json?t=${Date.now()}`, {}, 6000)
        .then(async (res) => {
          const contentType = res.headers.get('content-type');
          if (res.ok && contentType && contentType.includes('application/json')) {
            const data = await res.json();
            if (data && data.success && Array.isArray(data.plugins) && data.plugins.length > 0) {
              mergeAndSetPlugins(data.plugins, data.timestamp);
              if (data.ymm4Version && data.ymm4Version !== '不明') {
                setYmm4Version(data.ymm4Version);
                try { localStorage.setItem('ymm4_version_cache_v1', data.ymm4Version); } catch {}
              }
            }
          }
        })
        .catch(() => {});

      const serverPromise = fetchWithTimeout(
        forceFresh ? `/api/ymm4/plugins?force=true&t=${Date.now()}` : '/api/ymm4/plugins',
        {},
        forceFresh ? 15000 : 5000
      )
        .then(async (res) => {
          const contentType = res.headers.get('content-type');
          if (res.ok && contentType && contentType.includes('application/json')) {
            const data = await res.json();
            if (data && data.success && Array.isArray(data.plugins) && data.plugins.length > 0) {
              mergeAndSetPlugins(data.plugins, data.timestamp);
              if (data.ymm4Version && data.ymm4Version !== '不明') {
                setYmm4Version(data.ymm4Version);
              }
            }
          }
        })
        .catch(() => {});

      // Always prioritize ManjuBox API live check whenever a visitor opens the site
      const manjuPromise = fetchDirectYmm4PluginsProgressive((partialPlugins) => {
        mergeAndSetPlugins(partialPlugins);
      }).catch((e) => {
        console.warn('ManjuBox API progressive fetch failed:', e);
        return [] as YMM4Plugin[];
      });

      const [, , liveManjuPlugins] = await Promise.all([staticPromise, serverPromise, manjuPromise]);

      // 3. Stream external GitHub plugins progressively as each batch passes .ymme/.dll verification
      setIsStreamingMore(true);
      fetchExternalPlugins(liveManjuPlugins || [], (batch) => {
        mergeAndSetPlugins(batch);
      }).catch((e) => {
        console.warn('Progressive external fetch failed:', e);
      }).finally(() => {
        setIsStreamingMore(false);
      });

      if (!hasShownAny) {
        setError('プラグインデータの取得に失敗しました。');
      }
    } catch (err: any) {
      console.error('Error in loadPlugins:', err);
      if (!hasShownAny) {
        setError(err?.message || 'プラグイン情報の取得に失敗しました。');
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPlugins();
  }, []);

  // Compute available plugin types with counts (individual categories)
  const availableTypes = useMemo(() => {
    const typeMap = new Map<string, number>();
    for (const p of plugins) {
      const cats = getPluginCategories(p.type);
      for (const cat of cats) {
        typeMap.set(cat, (typeMap.get(cat) || 0) + 1);
      }
    }
    const list = Array.from(typeMap.entries()).map(([name, count]) => ({ name, count }));
    list.sort((a, b) => b.count - a.count);
    return list;
  }, [plugins]);

  const availableHosts = useMemo(() => {
    const hostMap = new Map<string, number>();
    for (const p of plugins) {
      const siteName = getSiteNameFromUrl(p.url || (p.links && p.links[0]?.url) || '');
      hostMap.set(siteName, (hostMap.get(siteName) || 0) + 1);
    }
    const list = Array.from(hostMap.entries()).map(([name, count]) => ({ name, count }));
    list.sort((a, b) => b.count - a.count);
    return list;
  }, [plugins]);

  // Compute counts for external auto-fetched plugins
  const githubExternalCount = useMemo(() => {
    return plugins.filter(
      (p) => p.isExternalSource && (p.isGithub || p.sourceName === 'GitHub')
    ).length;
  }, [plugins]);

  const boothExternalCount = useMemo(() => {
    return plugins.filter(
      (p) =>
        p.isExternalSource &&
        (!p.isGithub || p.sourceName === 'BOOTH' || p.sourceName === 'Booth')
    ).length;
  }, [plugins]);

  // Sync selectedTypes with availableTypes by default when categories change
  useEffect(() => {
    if (availableTypes.length > 0) {
      setFilterState((prev) => {
        // If uninitialized OR if all previously available types were selected, keep all selected by default
        if (
          prev.selectedTypes.length === 0 ||
          prev.selectedTypes.length >= availableTypes.length - 2
        ) {
          return {
            ...prev,
            selectedTypes: availableTypes.map((t) => t.name)
          };
        }
        return prev;
      });
    }
  }, [availableTypes]);

  // Sync selectedHosts with availableHosts by default when hosts change
  useEffect(() => {
    if (availableHosts.length > 0) {
      setFilterState((prev) => {
        // If uninitialized OR if all previously available hosts were selected, keep all selected by default
        if (
          (!prev.selectedHosts) ||
          prev.selectedHosts.length === 0 ||
          prev.selectedHosts.length >= availableHosts.length - 2
        ) {
          return {
            ...prev,
            selectedHosts: availableHosts.map((h) => h.name)
          };
        }
        return prev;
      });
    }
  }, [availableHosts]);

  const deferredFilterState = useDeferredValue(filterState);

  // Filter and Sort Plugins
  const filteredPlugins = useMemo(() => {
    return plugins
      .filter((p) => {
        // Search query filter
        if (deferredFilterState.searchQuery.trim()) {
          const q = deferredFilterState.searchQuery.toLowerCase().trim();
          const nameMatch = p.name.toLowerCase().includes(q);
          const authorMatch = p.author.toLowerCase().includes(q);
          const typeMatch = p.type.toLowerCase().includes(q);
          const descMatch = p.description.toLowerCase().includes(q);
          const ghMatch = p.githubRepo?.toLowerCase().includes(q);
          const tagMatch = p.tags?.some((t) => t.toLowerCase().includes(q));

          if (!nameMatch && !authorMatch && !typeMatch && !descMatch && !ghMatch && !tagMatch) {
            return false;
          }
        }

        // Multi-select category filter: If at least one category matches selectedTypes
        if (deferredFilterState.selectedTypes.length < availableTypes.length) {
          const cats = getPluginCategories(p.type);
          const hasMatch = cats.some((c) => deferredFilterState.selectedTypes.includes(c));
          if (!hasMatch) return false;
        }

        // Multi-select host filter
        if (deferredFilterState.selectedHosts && deferredFilterState.selectedHosts.length < availableHosts.length) {
          const siteName = getSiteNameFromUrl(p.url || (p.links && p.links[0]?.url) || '');
          if (!deferredFilterState.selectedHosts.includes(siteName)) return false;
        }

        // Distribution Status Filter (isEnabled: false = 配布終了)
        if (deferredFilterState.statusFilter === 'enabled') {
          if (p.isEnabled === false) return false;
        } else if (deferredFilterState.statusFilter === 'disabled') {
          if (p.isEnabled !== false) return false;
        }

        // External source 3-state toggle filters (Github自動取得 & Booth自動取得)
        const isGithubExt = p.isExternalSource && (p.isGithub || p.sourceName === 'GitHub');
        const isBoothExt = p.isExternalSource && (!p.isGithub || p.sourceName === 'BOOTH' || p.sourceName === 'Booth');

        const ghMode = deferredFilterState.githubExternalMode;
        const boothMode = deferredFilterState.boothExternalMode;

        // If either filter is set to 'only', restrict results to allowed sources
        if (ghMode === 'only' || boothMode === 'only') {
          let allowed = false;
          if (ghMode === 'only' && isGithubExt) allowed = true;
          if (boothMode === 'only' && isBoothExt) allowed = true;
          if (!allowed) return false;
        }

        // Hide logic
        if (isGithubExt && ghMode === 'hide') return false;
        if (isBoothExt && boothMode === 'hide') return false;

        return true;
      })
      .sort((a, b) => {
        if (deferredFilterState.sortBy === 'price') {
          const priceA = getPluginNumericPrice(a);
          const priceB = getPluginNumericPrice(b);
          if (priceA === -1 && priceB !== -1) return 1;
          if (priceB === -1 && priceA !== -1) return -1;
          if (priceA === -1 && priceB === -1) {
            return a.name.localeCompare(b.name, 'ja', { numeric: true });
          }
          const comp = priceA - priceB;
          return deferredFilterState.sortOrder === 'asc' ? comp : -comp;
        }

        if (deferredFilterState.sortBy === 'updatedAt') {
          // 更新日順:
          // 1. 更新日(updatedAt)の取得データを優先
          // 2. 更新日が取得できなかった組は公開日(publishedAt)として間間に配置
          // 3. それでも取得できなかったやつ(日付なし)は一番古いやつの後に配置
          const timeA = getPluginUpdatedEffectiveTime(a);
          const timeB = getPluginUpdatedEffectiveTime(b);

          if (timeA === null && timeB !== null) return 1;
          if (timeB === null && timeA !== null) return -1;
          if (timeA === null && timeB === null) {
            return a.name.localeCompare(b.name, 'ja', { numeric: true });
          }

          if (timeA !== timeB) {
            const comp = timeA - timeB;
            return deferredFilterState.sortOrder === 'asc' ? comp : -comp;
          }
          return a.name.localeCompare(b.name, 'ja', { numeric: true });
        }

        if (deferredFilterState.sortBy === 'publishedAt') {
          // 公開日順: 日付が取得できなかった組は一番古いやつの後に配置
          const timeA = getPluginPublishedEffectiveTime(a);
          const timeB = getPluginPublishedEffectiveTime(b);

          if (timeA === null && timeB !== null) return 1;
          if (timeB === null && timeA !== null) return -1;
          if (timeA === null && timeB === null) {
            return a.name.localeCompare(b.name, 'ja', { numeric: true });
          }

          if (timeA !== timeB) {
            const comp = timeA - timeB;
            return deferredFilterState.sortOrder === 'asc' ? comp : -comp;
          }
          return a.name.localeCompare(b.name, 'ja', { numeric: true });
        }

        let valA = '';
        let valB = '';

        if (deferredFilterState.sortBy === 'name') {
          valA = a.name;
          valB = b.name;
        } else if (deferredFilterState.sortBy === 'author') {
          valA = a.author;
          valB = b.author;
        } else if (deferredFilterState.sortBy === 'type') {
          valA = a.type || 'その他';
          valB = b.type || 'その他';
        }

        const comp = valA.localeCompare(valB, 'ja', { numeric: true });
        return deferredFilterState.sortOrder === 'asc' ? comp : -comp;
      });
  }, [plugins, deferredFilterState, availableTypes, availableHosts]);

  // Paginated plugins list
  const totalPages =
    filterState.pageSize === 'all'
      ? 1
      : Math.max(1, Math.ceil(filteredPlugins.length / filterState.pageSize));

  const currentPageSafe = Math.min(filterState.currentPage, totalPages);

  const paginatedPlugins = useMemo(() => {
    if (filterState.pageSize === 'all') return filteredPlugins;
    const start = (currentPageSafe - 1) * filterState.pageSize;
    return filteredPlugins.slice(start, start + filterState.pageSize);
  }, [filteredPlugins, filterState.pageSize, currentPageSafe]);

  // Toggle Single Selection
  const handleToggleSelect = React.useCallback((plugin: YMM4Plugin) => {
    setSelectedPluginIds((prev) => {
      const next = new Set(prev);
      if (next.has(plugin.id)) {
        next.delete(plugin.id);
      } else {
        next.add(plugin.id);
      }
      return next;
    });
  }, []);

  // Select all visible (paginated) plugins vs clear visible
  const isAllVisibleSelected =
    paginatedPlugins.length > 0 &&
    paginatedPlugins.every((p) => selectedPluginIds.has(p.id));

  const handleSelectAllVisible = () => {
    setSelectedPluginIds((prev) => {
      const next = new Set(prev);
      if (isAllVisibleSelected) {
        paginatedPlugins.forEach((p) => next.delete(p.id));
      } else {
        paginatedPlugins.forEach((p) => next.add(p.id));
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedPluginIds(new Set());
  };

  // Get selected plugin objects
  const selectedPluginsList = useMemo(() => {
    return plugins.filter((p) => selectedPluginIds.has(p.id));
  }, [plugins, selectedPluginIds]);

  // Reset filter handler
  const handleResetFilters = () => {
    setFilterState({
      searchQuery: '',
      selectedTypes: availableTypes.map((t) => t.name),
      selectedHosts: availableHosts.map((h) => h.name),
      hostFilter: 'all',
      statusFilter: 'all',
      sortBy: 'publishedAt',
      sortOrder: 'desc',
      pageSize: 20,
      currentPage: 1,
      batchDownloadMode: 'zip',
      githubExternalMode: 'show',
      boothExternalMode: 'show'
    });
  };

  const isFiltered =
    filterState.searchQuery !== '' ||
    filterState.selectedTypes.length < availableTypes.length ||
    filterState.hostFilter !== 'all' ||
    filterState.statusFilter !== 'all' ||
    filterState.githubExternalMode !== 'show' ||
    filterState.boothExternalMode !== 'show';

  return (
    <div className="min-h-screen bg-zinc-100 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col font-mono pb-24">
      
      {/* Header Navigation with Top-Right Menu Toggle */}
      <Navbar
        themeMode={themeMode}
        onThemeChange={handleThemeChange}
        onRefresh={() => loadPlugins(true)}
        isRefreshing={isLoading}
        lastUpdated={lastUpdated}
        totalCount={plugins.length}
        onOpenDrawer={() => setIsDrawerOpen(true)}
        isFiltered={isFiltered}
      />

      {/* Main Layout Wrapper */}
      <div className="flex-1 flex w-full mx-auto">
        
        {/* Side Menu Filter & Settings (Desktop Fixed / Mobile Drawer) */}
        <SideDrawer
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          filterState={filterState}
          onFilterChange={(newFields) =>
            setFilterState((prev) => ({ ...prev, ...newFields }))
          }
          availableTypes={availableTypes}
          availableHosts={availableHosts}
          matchedCount={filteredPlugins.length}
          totalCount={plugins.length}
          githubExternalCount={githubExternalCount}
          boothExternalCount={boothExternalCount}
          ymm4Version={ymm4Version}
          onResetFilters={handleResetFilters}
          isAllVisibleSelected={isAllVisibleSelected}
          onSelectAllVisible={handleSelectAllVisible}
        />

        {/* Main Content */}
        <main className="flex-1 w-full px-4 py-6 sm:px-6 space-y-6 min-w-0">
          
          {/* Top Pagination & Stats Bar */}
          {!isLoading && !error && filteredPlugins.length > 0 && (
            <div className="p-3 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-100 flex flex-wrap items-center justify-between gap-3 text-xs font-mono shadow-sm">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="text-zinc-800 dark:text-zinc-200 font-bold">
                  表示中: { (currentPageSafe - 1) * (filterState.pageSize === 'all' ? filteredPlugins.length : filterState.pageSize as number) + 1 } - { filterState.pageSize === 'all' ? filteredPlugins.length : Math.min(currentPageSafe * (filterState.pageSize as number), filteredPlugins.length) } 件 / 全 {filteredPlugins.length} 件
                </div>

                {/* Page Size Selector */}
                <div className="flex items-center gap-1 bg-zinc-100 dark:bg-zinc-800 p-1 border border-zinc-300 dark:border-zinc-700 text-[11px] flex-wrap">
                  <span className="text-zinc-500 dark:text-zinc-400 px-1 font-bold">表示数:</span>
                  {[5, 10, 20, 50, 100, 'all'].map((size) => (
                    <button
                      key={String(size)}
                      onClick={() =>
                        setFilterState((prev) => ({
                          ...prev,
                          pageSize: size as PageSize,
                          currentPage: 1
                        }))
                      }
                      className={`px-2 py-0.5 text-center transition-colors cursor-pointer font-bold ${
                        filterState.pageSize === size
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300'
                      }`}
                    >
                      {size === 'all' ? '全体' : `${size}件`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Sort Control between display count/page size and pagination controls */}
              <div className="flex items-center gap-2">
                <span className="text-zinc-500 dark:text-zinc-400 font-bold">並び替え:</span>
                <select
                  value={filterState.sortBy}
                  onChange={(e) => setFilterState((prev) => ({ ...prev, sortBy: e.target.value as any, currentPage: 1 }))}
                  className="p-1 bg-zinc-50 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-200 text-xs font-mono cursor-pointer"
                >
                  <option value="updatedAt">更新日順</option>
                  <option value="publishedAt">公開日順</option>
                  <option value="name">プラグイン名順</option>
                  <option value="author">作者名順</option>
                  <option value="type">カテゴリー順</option>
                  <option value="price">価格順</option>
                </select>
                <button
                  onClick={() => setFilterState((prev) => ({ ...prev, sortOrder: prev.sortOrder === 'asc' ? 'desc' : 'asc', currentPage: 1 }))}
                  className="p-1 bg-zinc-100 dark:bg-zinc-800 border border-zinc-900 dark:border-zinc-200 text-[10px] font-bold hover:bg-zinc-900 hover:text-white dark:hover:bg-zinc-100 dark:hover:text-zinc-900 transition-colors cursor-pointer px-2"
                >
                  {filterState.sortOrder === 'asc' ? '昇順' : '降順'}
                </button>
              </div>

              {filterState.pageSize !== 'all' && totalPages > 1 && (
                <div>
                  <PaginationControls
                    currentPage={currentPageSafe}
                    totalPages={totalPages}
                    onPageChange={(page) =>
                      setFilterState((prev) => ({ ...prev, currentPage: page }))
                    }
                  />
                </div>
              )}
            </div>
          )}

          {/* Loading State */}
          {isLoading && (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-zinc-600 dark:text-zinc-400 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-100">
              <RefreshCw className="w-8 h-8 animate-spin text-zinc-900 dark:text-zinc-100" />
              <p className="text-sm font-bold">Manjubox API からプラグイン情報を取得中...</p>
            </div>
          )}

          {/* Streaming More Indicator */}
          {!isLoading && isStreamingMore && (
            <div className="flex items-center gap-2 px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400 border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 rounded">
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>GitHub からプラグインを追加取得中...</span>
            </div>
          )}

          {/* Error State */}
          {!isLoading && error && (
            <div className="p-6 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-100 space-y-3">
              <div className="flex items-center gap-2 text-red-600 dark:text-red-400 font-bold text-base">
                <AlertCircle className="w-5 h-5" />
                <span>エラーが発生しました</span>
              </div>
              <p className="text-xs text-zinc-700 dark:text-zinc-300">{error}</p>
              <button
                onClick={() => loadPlugins(true)}
                className="px-4 py-2 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-bold border border-zinc-900 dark:border-zinc-100 cursor-pointer"
              >
                再読み込みを試す
              </button>
            </div>
          )}

          {/* No Results Match State */}
          {!isLoading && !error && filteredPlugins.length === 0 && (
            <div className="py-16 text-center bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-100 p-6 space-y-3">
              <Info className="w-8 h-8 mx-auto text-zinc-400" />
              <h3 className="font-bold text-base text-zinc-900 dark:text-zinc-100">
                該当するプラグインが見つかりませんでした
              </h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">
                検索キーワードやカテゴリー、配布ステータスフィルターの条件を変更してお試しください。
              </p>
              <button
                onClick={handleResetFilters}
                className="px-4 py-2 bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 text-xs font-bold border border-zinc-900 dark:border-zinc-100 cursor-pointer inline-block"
              >
                フィルターを初期化
              </button>
            </div>
          )}

          {/* Plugin Cards Grid */}
          {!isLoading && !error && filteredPlugins.length > 0 && (
            <>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4">
                {paginatedPlugins.map((plugin) => (
                  <PluginCard
                    key={plugin.id}
                    plugin={plugin}
                    isSelected={selectedPluginIds.has(plugin.id)}
                    onToggleSelect={handleToggleSelect}
                    onOpenVersions={setVersionModalPlugin}
                    onOpenDetails={setDetailModalPlugin}
                  />
                ))}
              </div>

              {/* Bottom Pagination Bar */}
              {filterState.pageSize !== 'all' && totalPages > 1 && (
                <div className="p-4 bg-white dark:bg-zinc-900 border-2 border-zinc-900 dark:border-zinc-100 flex flex-col md:flex-row items-center justify-between gap-3 text-xs">
                  <div className="text-zinc-600 dark:text-zinc-400 font-bold">
                    全 {filteredPlugins.length} 件中 { (currentPageSafe - 1) * (filterState.pageSize as number) + 1 } 〜 { Math.min(currentPageSafe * (filterState.pageSize as number), filteredPlugins.length) } 件目を表示
                  </div>

                  <PaginationControls
                    currentPage={currentPageSafe}
                    totalPages={totalPages}
                    onPageChange={(page) =>
                      setFilterState((prev) => ({ ...prev, currentPage: page }))
                    }
                  />
                </div>
              )}
              <InfoModal isOpen={isInfoModalOpen} onClose={() => setIsInfoModalOpen(false)} siteVersion={SITE_VERSION} ymm4Version={ymm4Version} />
    </>
          )}

        </main>
      </div>

      {/* Sticky Bottom Bar for Batch Download Selection */}
      <BatchDownloadBar
        selectedPlugins={selectedPluginsList}
        onClearSelection={handleClearSelection}
        onSelectAllVisible={handleSelectAllVisible}
        onExecuteBatch={() => setIsBatchModalOpen(true)}
        isAllVisibleSelected={isAllVisibleSelected}
      />

      {/* Version Selection Modal */}
      {versionModalPlugin && (
        <VersionModal
          plugin={versionModalPlugin}
          onClose={() => setVersionModalPlugin(null)}
        />
      )}

      {/* Plugin Detail Modal */}
      {detailModalPlugin && (
        <PluginDetailModal
          plugin={detailModalPlugin}
          onClose={() => setDetailModalPlugin(null)}
          onOpenVersions={setVersionModalPlugin}
          isSelected={selectedPluginIds.has(detailModalPlugin.id)}
          onToggleSelect={handleToggleSelect}
        />
      )}

      {/* Batch Download Modal */}
      {isBatchModalOpen && (
        <BatchDownloadModal
          selectedPlugins={selectedPluginsList}
          batchDownloadMode={filterState.batchDownloadMode}
          onClose={() => setIsBatchModalOpen(false)}
          onClearSelection={handleClearSelection}
        />
      )}

      {/* Footer */}
      <footer className="mt-12 py-6 bg-white dark:bg-zinc-900 border-t-2 border-zinc-900 dark:border-zinc-100 text-center text-xs text-zinc-500">
        <div className="max-w-7xl mx-auto px-4 flex flex-col items-center justify-center gap-2">
          <div className="flex items-center gap-2">
            <img src="./ymm4pluginportal.png" alt="YMM4プラグインポータルサイト Logo" className="w-5 h-5 object-contain" />
            <a
              href="https://github.com/HAIsanGames813/YMM4PluginPortal"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-bold text-zinc-900 dark:text-zinc-100 hover:underline hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
            >
              <span>YMM4プラグインポータルサイト</span>
              <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
            </a>
          </div>
          <button
            onClick={() => setIsInfoModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-zinc-900 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 rounded-lg border border-zinc-300 dark:border-zinc-700 transition-colors shadow-sm"
          >
            <Info className="w-3.5 h-3.5" />
            <span>サイト情報・バージョン履歴 (README)</span>
          </button>
        </div>
      </footer>

    </div>
  );
}
