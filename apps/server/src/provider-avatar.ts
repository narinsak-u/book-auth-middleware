import dns from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList } from "node:net";
import { maxAvatarBytes, normalizeAvatar } from "./avatar-image";

const origins = {
  github: "https://avatars.githubusercontent.com",
  google: "https://lh3.googleusercontent.com",
} as const;

const reserved = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) reserved.addSubnet(network, bits);

export async function downloadProviderAvatar(provider: keyof typeof origins, image: string) {
  let url: URL;
  try {
    url = new URL(image);
  } catch {
    return;
  }
  if (url.origin !== origins[provider] || url.username || url.password) return;

  try {
    const resolver = new dns.Resolver({ timeout: 1500, tries: 1 });
    const addresses = await resolver.resolve4(url.hostname);
    const address = addresses[0];
    if (!address || addresses.some((ip) => reserved.check(ip))) return;
    const { promise, resolve, reject } = Promise.withResolvers<IncomingMessage>();
    https.get({
      hostname: address,
      path: url.pathname + url.search,
      servername: url.hostname,
      headers: { host: url.hostname },
      agent: false,
      rejectUnauthorized: true,
      signal: AbortSignal.timeout(3000),
    }, resolve).once("error", reject);
    const response = await promise;
    const type = response.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    if (response.statusCode !== 200 || Number(response.headers["content-length"]) > maxAvatarBytes ||
        (type !== "image/png" && type !== "image/jpeg" && type !== "image/webp")) {
      response.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxAvatarBytes) {
        response.destroy();
        return;
      }
      chunks.push(chunk);
    }
    return await normalizeAvatar(Buffer.concat(chunks, size), type);
  } catch {
    return;
  }
}
