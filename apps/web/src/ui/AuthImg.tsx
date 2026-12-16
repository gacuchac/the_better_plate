import { useEffect, useState, type ImgHTMLAttributes } from "react";
import { authedFetch } from "../api.ts";
import { IS_NATIVE } from "../native.ts";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "crossOrigin"> & { src: string; signedIn?: boolean };

/**
 * An image that may need the signed-in session. On the web the cookie goes with it
 * (crossOrigin="use-credentials"); in the iPhone app there is no cookie, so the picture is fetched
 * with the bearer token and shown from memory (ADR-016).
 */
export function AuthImg({ src, signedIn = true, ...rest }: Props) {
  if (!IS_NATIVE || !signedIn) return <img src={src} crossOrigin={signedIn ? "use-credentials" : undefined} {...rest} />;
  return <NativeImg src={src} {...rest} />;
}

const cache = new Map<string, Promise<string>>();
const MAX = 200;

function blobUrl(src: string): Promise<string> {
  let hit = cache.get(src);
  if (!hit) {
    hit = authedFetch(src).then(async (res) => {
      if (!res.ok) throw new Error(String(res.status));
      return URL.createObjectURL(await res.blob());
    });
    hit.catch(() => cache.delete(src));
    cache.set(src, hit);
    if (cache.size > MAX) {
      const [oldest, url] = cache.entries().next().value!;
      cache.delete(oldest);
      void url.then(URL.revokeObjectURL, () => {});
    }
  }
  return hit;
}

/** Forgets the account's pictures (on sign-out). */
export function clearImageCache() {
  for (const url of cache.values()) void url.then(URL.revokeObjectURL, () => {});
  cache.clear();
}

function NativeImg({ src, alt, ...rest }: Omit<Props, "signedIn">) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    blobUrl(src).then((u) => live && setUrl(u), () => {});
    return () => void (live = false);
  }, [src]);
  return url ? <img src={url} alt={alt} {...rest} /> : <span className={rest.className} role={alt ? "img" : undefined} aria-label={alt || undefined} />;
}
