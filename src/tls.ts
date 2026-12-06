import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as nodeTls from "node:tls";
import type { Agent, RequestInit as UndiciRequestInit } from "undici";

function bundle(file: string, variable: string): string[] {
  try {
    const certs = readFileSync(file, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if (!certs?.length) throw new Error();
    for (const cert of certs) new X509Certificate(cert);
    return certs;
  } catch {
    throw new Error(`${variable} must point to a readable PEM certificate bundle.`);
  }
}

/** Node's bundled trust does not normally consult SSL_CERT_FILE. Extend it
 * for this CLI's connections without changing the process-wide dispatcher. */
export function privateCaTransport(env: NodeJS.ProcessEnv) {
  const file = env.SSL_CERT_FILE;
  if (!file) return null;
  const { Agent, fetch: undiciFetch, WebSocket: UndiciWebSocket } = createRequire(import.meta.url)("undici") as typeof import("undici");
  const bun = Boolean(process.versions.bun);
  let ca: string[] | undefined;
  let dispatcher: Agent | undefined;
  const certificates = () => ca ??= [
    ...(typeof nodeTls.getCACertificates === "function" && !bun ? nodeTls.getCACertificates("default") : nodeTls.rootCertificates),
    ...(env.NODE_EXTRA_CA_CERTS ? bundle(env.NODE_EXTRA_CA_CERTS, "NODE_EXTRA_CA_CERTS") : []),
    ...bundle(file, "SSL_CERT_FILE"),
  ];
  const agent = () => dispatcher ??= new Agent({ connect: { ca: certificates(), rejectUnauthorized: true } });

  return {
    // The CLI and SDK pass URLs. Pair Undici's fetch with its own dispatcher:
    // the version bundled in newer Node releases uses a different protocol.
    fetch: ((url: string | URL, init?: RequestInit) => bun
      ? globalThis.fetch(url, { ...init, tls: { ca: certificates(), rejectUnauthorized: true } })
      : undiciFetch(url, { ...init as UndiciRequestInit, dispatcher: agent() })) as typeof fetch,
    openWebSocket: (url: string) => new UndiciWebSocket(url, { dispatcher: agent() }) as unknown as WebSocket,
  };
}
