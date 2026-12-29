/**
 * Whether a server is behind this client, ported from web's `resolveVersionMismatch`
 * (apps/web/src/versionSkew.ts). Nightly builds compare whole, releases by their core.
 */
import { T3_CLIENT_VERSION, T3Shared } from "../t3-bridge/index.ts";

const { compareSemverVersions, parseSemver } = T3Shared.Semver;

export function serverIsBehind(serverVersion: string, clientVersion: string = T3_CLIENT_VERSION): boolean {
  const server = serverVersion.trim();
  const client = clientVersion.trim();
  if (server.length === 0 || client.length === 0) return false;
  const serverCore = server.replace(/[-+].*$/, "");
  const clientCore = client.replace(/[-+].*$/, "");
  if (!parseSemver(serverCore) || !parseSemver(clientCore)) return server !== client;
  const nightlies = parseSemver(client)?.prerelease[0] === "nightly" && parseSemver(server)?.prerelease[0] === "nightly";
  return compareSemverVersions(nightlies ? server : serverCore, nightlies ? client : clientCore) < 0;
}
