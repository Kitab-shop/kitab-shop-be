import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Downloads a picture an admin linked to in a bulk-import sheet, so the shop
 * keeps its own copy instead of showing it from someone else's site (where it
 * breaks the day that site moves it or blocks hot-linking).
 *
 * The server is fetching an address typed into a spreadsheet, so it refuses
 * anything that is not a public website: plain http, private and loopback
 * addresses (the VPS's own services, the cloud metadata endpoint), and
 * redirects that lead to any of those. Every hop is checked, not just the
 * first. Bodies are capped while streaming, not after.
 */

export const REMOTE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export class RemoteImageError extends Error {}

const ipv4Parts = (address) => address.split(".").map(Number);

const isPrivateIpv4 = (address) => {
  const [a, b] = ipv4Parts(address);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, incl. cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast and reserved
  );
};

export const isPrivateAddress = (address) => {
  const value = String(address || "").toLowerCase();
  if (isIP(value) === 4) return isPrivateIpv4(value);
  if (isIP(value) !== 6) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return (
    value === "::" ||
    value === "::1" ||
    /^f[cd]/.test(value) || // unique local fc00::/7
    /^fe[89ab]/.test(value) || // link-local fe80::/10
    /^ff/.test(value) // multicast
  );
};

const assertPublicHost = async (url, resolveHost) => {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await resolveHost(host);
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new RemoteImageError("the link does not point to a public website");
  }
};

const readCapped = async (response, maxBytes) => {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new RemoteImageError("the picture is larger than 10 MB");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) throw new RemoteImageError("the picture is larger than 10 MB");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

/**
 * Returns the picture's bytes. Throws RemoteImageError with a plain-language
 * reason the admin page can show next to the link.
 *
 * `fetchImpl` and `resolveHost` exist for tests.
 */
export const fetchRemoteImage = async (
  link,
  {
    timeoutMs = 15_000,
    maxBytes = REMOTE_IMAGE_MAX_BYTES,
    fetchImpl = fetch,
    resolveHost = (host) => lookup(host, { all: true, verbatim: true }),
  } = {},
) => {
  let url;
  try {
    url = new URL(String(link));
  } catch {
    throw new RemoteImageError("the link is not a valid web address");
  }

  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (url.protocol !== "https:") throw new RemoteImageError("the link must start with https://");
      await assertPublicHost(url, resolveHost);

      const response = await fetchImpl(url, {
        redirect: "manual",
        signal,
        headers: { accept: "image/*" },
      });

      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new RemoteImageError(`the website answered "${response.status}" instead of sending the picture`);
      }
      return await readCapped(response, maxBytes);
    }
    throw new RemoteImageError("the link redirects too many times");
  } catch (error) {
    if (error instanceof RemoteImageError) throw error;
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new RemoteImageError("the website took too long to send the picture");
    }
    if (error?.code === "ENOTFOUND" || error?.code === "EAI_AGAIN") {
      throw new RemoteImageError("the website could not be found");
    }
    throw new RemoteImageError("the picture could not be downloaded");
  }
};

/** A readable name for the stored copy: the link's file name, without its extension. */
export const remoteImageBaseName = (link) => {
  try {
    const last = decodeURIComponent(new URL(link).pathname.split("/").filter(Boolean).pop() || "");
    return last.replace(/\.[^.]+$/, "") || "cover";
  } catch {
    return "cover";
  }
};
