export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 8000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const CUSTOM_PROXY_BASE =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_CORS_PROXY_URL) || '';

const DEFAULT_CORS_PROXIES = [
  ...(CUSTOM_PROXY_BASE
    ? [(url: string) => `${CUSTOM_PROXY_BASE}${encodeURIComponent(url)}`]
    : []),
  (url: string) => `https://proxy.corsfix.com/?${url}`,
  (url: string) => `https://api.cors.lol/?url=${encodeURIComponent(url)}`,
  (url: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
  (url: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(url)}`
];

export interface CorsFallbackOptions {
  timeoutMs?: number;
  skipDirect?: boolean;
  raceProxies?: boolean;
  validate?: (res: Response) => Promise<boolean> | boolean;
}

export async function fetchViaCorsProxies(
  targetUrl: string,
  options: CorsFallbackOptions = {}
): Promise<Response | null> {
  const {
    timeoutMs = 7000,
    skipDirect = false,
    raceProxies = true,
    validate
  } = options;

  const tryFetch = async (url: string): Promise<Response> => {
    const res = await fetchWithTimeout(url, {}, timeoutMs);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (validate) {
      const ok = await validate(res.clone());
      if (!ok) {
        throw new Error('Validation failed');
      }
    }
    return res;
  };

  if (!skipDirect) {
    try {
      return await tryFetch(targetUrl);
    } catch {
      // Direct fetch failed (e.g. CORS or network), fall back to proxies
    }
  }

  const proxyUrls = DEFAULT_CORS_PROXIES.map((fn) => fn(targetUrl));

  if (raceProxies) {
    try {
      return await Promise.any(proxyUrls.map((proxyUrl) => tryFetch(proxyUrl)));
    } catch {
      return null;
    }
  }

  for (const proxyUrl of proxyUrls) {
    try {
      return await tryFetch(proxyUrl);
    } catch {
      // Try next proxy
    }
  }

  return null;
}
